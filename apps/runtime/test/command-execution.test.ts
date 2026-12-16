import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { CommandRunInputSchema, type RpcRequest } from '@rcm/protocol'

import { commandDecision, commandRequiresApproval } from '../src/operations/command/approval/policy'
import {
  listCommands,
  resolveCommandRequest,
  validateLocalCommand,
} from '../src/operations/command/core/registry'
import { commandExecutionProvider } from '../src/operations/command/execution/provider'
import { COMMAND_TIMEOUT_MS } from '../src/operations/command/tools/run'
import { runCheckedCommand } from '../src/operations/command/tools/run'
import { execute } from '../src/operations/executors'
import { WRITE_APPROVAL_TIMEOUT_MS, WriteApprovalQueue } from '../src/requests/write-approvals'
import type { LocalWorkspace } from '../src/workspace/state'

let root: string
const registered = {
  id: 'echo-test',
  name: '输出测试',
  executable: process.execPath,
  args: ['registered.cjs'],
}
const workspace = (command: 'deny' | 'approval' | 'allow' = 'allow'): LocalWorkspace => ({
  id: 'test-workspace',
  name: '测试工作区',
  root,
  enabled: true,
  policies: { fileRead: 'allow', fileWrite: 'allow', gitRead: 'allow', gitWrite: 'allow', command },
  commands: [registered],
})
const rpc = (payload: unknown): RpcRequest => ({
  kind: 'request',
  version: 2,
  id: 'test-request',
  workspaceId: 'test-workspace',
  operation: 'command.run',
  payload,
  deadlineAt: Date.now() + 10000,
})
const temporary = () => ({ executable: 'node', args: ['--version'] })
beforeEach(async () => {
  // 使用规范化的授权根目录，使审批预览与执行目录一致。
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rcm-command-')))
  await fs.writeFile(path.join(root, 'registered.cjs'), 'process.stdout.write("registered-ok")')
  await fs.writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({
      name: 'fixture',
      scripts: Object.fromEntries(
        [
          'build',
          'lint',
          'lint:fix',
          'format',
          'format:check',
          'test',
          'check',
          'typecheck',
          'dev',
        ].map((name) => [name, 'node registered.cjs']),
      ),
      workspaces: ['packages/*'],
    }),
  )
  for (const name of ['runtime', 'publish']) {
    const child = path.join(root, 'packages', name)
    await fs.mkdir(child, { recursive: true })
    await fs.writeFile(
      path.join(child, 'package.json'),
      JSON.stringify({
        name: name === 'runtime' ? '@rcm/runtime' : 'publish',
        scripts: { lint: 'node check.cjs', test: 'node check.cjs' },
      }),
    )
    await fs.writeFile(path.join(child, 'check.cjs'), 'process.stdout.write("ok")')
  }
})
afterEach(async () => {
  jest.useRealTimers()
  await fs.rm(root, { recursive: true, force: true })
})

test('内置和本机登记命令免审批，临时命令遵循工作区策略', () => {
  for (const command of ['build', 'pnpm-lint', 'npm-lint', registered.id]) {
    expect(commandRequiresApproval(workspace('allow'), { command })).toBe(false)
    expect(commandRequiresApproval(workspace('approval'), { command })).toBe(false)
  }
  expect(commandRequiresApproval(workspace('allow'), temporary())).toBe(false)
  expect(commandRequiresApproval(workspace('approval'), temporary())).toBe(true)
})

test('已登记命令在 allow 和 approval 下均可直接运行', async () => {
  await expect(execute(workspace(), rpc({ command: registered.id }))).resolves.toMatchObject({
    exitCode: 0,
    output: 'registered-ok',
  })
  await expect(
    execute(workspace('approval'), rpc({ command: registered.id })),
  ).resolves.toMatchObject({
    exitCode: 0,
    output: 'registered-ok',
  })
})

test('执行回调只提供脱敏命令，审批被拒绝时没有执行记录', async () => {
  const record = jest.fn()
  await execute(workspace(), rpc({ command: registered.id }), { onCommandExecution: record })
  expect(record).toHaveBeenCalledWith({ executable: 'node', args: ['[已隐藏]'] })
  record.mockClear()
  await expect(
    execute(workspace('approval'), rpc(temporary()), { onCommandExecution: record }),
  ).rejects.toThrow('COMMAND_APPROVAL_REQUIRED')
  expect(record).not.toHaveBeenCalled()
})

test('普通临时命令逐次审批，展示完整命令且批准只消费一次', async () => {
  const w = workspace('approval')
  const request = rpc(temporary())
  await expect(execute(w, request)).rejects.toThrow('COMMAND_APPROVAL_REQUIRED')
  const queue = new WriteApprovalQueue()
  const pending = queue.request(request, w)
  const [item] = queue.list()
  expect(item.command).toMatchObject({
    cwd: root,
    registered: false,
  })
  expect(item.command?.text).toBe('node --version')
  expect(queue.answer(item.id, true)).toBe(true)
  expect(queue.answer(item.id, true)).toBe(false)
  const decision = await pending
  expect(decision.approved).toBe(true)
  await expect(
    execute(w, request, { expectedFingerprint: decision.resourceHash }),
  ).resolves.toMatchObject({
    exitCode: 0,
    output: expect.stringMatching(/^v\d/),
  })
  expect(w.commands).toEqual([registered])
  expect(queue.list()).toHaveLength(0)
})

test('已生成的审批指纹不能用于不同参数或程序，即便当前策略免审批', async () => {
  const w = workspace('approval')
  const request = rpc({ command: registered.id })
  const queue = new WriteApprovalQueue()
  const pending = queue.request(request, w)
  queue.answer(queue.list()[0].id, true)
  const { resourceHash } = await pending
  await expect(execute(w, request, { expectedFingerprint: resourceHash })).resolves.toMatchObject({
    output: 'registered-ok',
  })
  const changed = { ...w, commands: [{ ...registered, args: ['--version'] }] }
  await expect(execute(changed, request, { expectedFingerprint: resourceHash })).rejects.toThrow(
    'COMMAND_APPROVAL_REQUIRED',
  )
  await expect(
    execute(w, rpc({ ...temporary(), args: ['--version'] }), { expectedFingerprint: resourceHash }),
  ).rejects.toThrow('COMMAND_APPROVAL_REQUIRED')
})

test('禁止和停用均不能被本机审批指纹绕过', async () => {
  const queue = new WriteApprovalQueue()
  const request = rpc(temporary())
  const pending = queue.request(request, workspace())
  queue.answer(queue.list()[0].id, true)
  const { resourceHash } = await pending
  await expect(
    execute(workspace('deny'), request, { expectedFingerprint: resourceHash }),
  ).rejects.toThrow('POLICY_DENIED')
  await expect(
    execute({ ...workspace(), enabled: false }, request, { expectedFingerprint: resourceHash }),
  ).rejects.toThrow('WORKSPACE_DISABLED')
})

test.each(['拒绝', '超时', '断线', '撤销'] as const)(
  '%s 后临时命令未获得执行授权',
  async (action) => {
    jest.useFakeTimers()
    const queue = new WriteApprovalQueue()
    const request = rpc(temporary())
    const w = workspace('approval')
    const pending = queue.request(request, w)
    const id = queue.list()[0].id
    if (action === '拒绝') queue.answer(id, false)
    if (action === '超时') jest.advanceTimersByTime(WRITE_APPROVAL_TIMEOUT_MS)
    if (action === '断线') queue.cancelAll()
    if (action === '撤销') queue.rejectWorkspace(w.id)
    const decision = await pending
    expect(decision.approved).toBe(false)
    expect(queue.answer(id, true)).toBe(false)
    expect(decision.resourceHash).toBeUndefined()
    jest.useRealTimers()
    await expect(
      execute(w, request, { expectedFingerprint: decision.resourceHash }),
    ).rejects.toThrow('COMMAND_APPROVAL_REQUIRED')
  },
)

test('命令 ID 与临时程序参数互斥，不允许悄悄覆盖固定参数或传入未知字段', () => {
  for (const input of [
    {},
    { command: 'build', args: ['--help'] },
    { command: 'build', executable: 'other' },
    { executable: 'node', shell: true },
    { executable: 'node', args: ['bad\0arg'] },
  ])
    expect(() => CommandRunInputSchema.parse(input)).toThrow()
  expect(() => resolveCommandRequest(workspace(), { command: 'not-registered' })).toThrow(
    'COMMAND_NOT_ALLOWED',
  )
  expect(resolveCommandRequest(workspace(), { executable: 'node' })).toMatchObject({
    registered: false,
    command: { args: [] },
  })
})

test('本地登记的高风险命令仅在审批执行模式下审批', () => {
  for (const policy of ['allow', 'approval'] as const) {
    const w = workspace(policy)
    w.commands = [{ ...registered, executable: 'npm', args: ['publish'] }]
    expect(commandDecision(w, { command: registered.id })).toMatchObject({
      risk: { level: 'high' },
      requiresApproval: policy === 'approval',
    })
  }
})

test.each(['pnpm', 'npm', 'yarn', 'bun'])('内置 %s 支持全部项目任务', (executable) => {
  const w = workspace()
  for (const task of [
    'typecheck',
    'test',
    'build',
    'lint',
    'format',
    'lint:fix',
    'format:check',
    'check',
  ]) {
    const command = executable + '-' + task.replace(':', '-')
    expect(listCommands(w).find((item) => item.id === command)).toMatchObject({
      executable,
      args: ['run', task],
      timeoutMs: task.startsWith('format') ? 120_000 : 600_000,
    })
    expect(commandRequiresApproval(w, { command })).toBe(false)
    expect(commandRequiresApproval(workspace('approval'), { command })).toBe(false)
    expect(
      commandDecision(workspace('approval'), { executable, args: ['run', task] }),
    ).toMatchObject({ source: 'builtin', requiresApproval: false })
    if (['pnpm', 'yarn'].includes(executable))
      expect(commandDecision(workspace('approval'), { executable, args: [task] })).toMatchObject({
        source: 'builtin',
        requiresApproval: false,
      })
    expect(
      commandDecision(workspace('approval'), { executable, args: ['run', task, '--extra'] })
        .requiresApproval,
    ).toBe(true)
  }
})

test('历史自定义同名命令优先且不允许新增内置同名登记项', () => {
  const w = workspace()
  const custom = { ...registered, id: 'lint', timeoutMs: 1200 }
  w.commands = [custom]
  expect(listCommands(w).filter((item) => item.id === 'lint')).toEqual([custom])
  expect(resolveCommandRequest(w, { command: 'lint' }).command).toEqual(custom)
  expect(() => validateLocalCommand(custom)).toThrow('INVALID_COMMAND')
})

test.each(['pnpm', 'npm'])('内置 %s lint 命令执行项目检查脚本', async (executable) => {
  await fs.writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({ scripts: { lint: 'node lint.cjs' } }),
  )
  await fs.writeFile(path.join(root, 'lint.cjs'), 'process.stdout.write("builtin-lint-ok")')
  const command = executable + '-lint'
  const w = workspace()
  w.commands = [
    ...w.commands!,
    { id: 'lint', name: '自定义检查', executable: 'pnpm', args: ['run', 'lint'] },
  ]
  expect(resolveCommandRequest(w, { command }).command).toMatchObject({
    executable,
    args: ['run', 'lint'],
  })
  await expect(execute(w, rpc({ command }))).resolves.toMatchObject({
    exitCode: 0,
    output: expect.stringContaining('builtin-lint-ok'),
  })
})

test('内置 pnpm 命令可以启动项目脚本，包括 Windows 命令启动器', async () => {
  await fs.writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({ scripts: { build: 'node build.cjs' } }),
  )
  await fs.writeFile(path.join(root, 'build.cjs'), 'process.stdout.write("builtin-build-ok")')
  await expect(execute(workspace(), rpc({ command: 'build' }))).resolves.toMatchObject({
    exitCode: 0,
    output: expect.stringContaining('builtin-build-ok'),
  })
})

/** 长任务使用本地登记的超时，远程 command.run 不允许任意指定超时。 */
test('普通命令默认一分钟，项目长任务使用独立时限', () => {
  expect(COMMAND_TIMEOUT_MS).toBe(60_000)
  for (const command of ['build', 'typecheck', 'test', 'lint', 'pnpm-lint', 'npm-lint'])
    expect(resolveCommandRequest(workspace(), { command }).command.timeoutMs).toBe(600_000)
  expect(resolveCommandRequest(workspace(), { command: 'format' }).command.timeoutMs).toBe(120_000)
  expect(
    resolveCommandRequest(workspace(), { command: registered.id }).command.timeoutMs,
  ).toBeUndefined()
  expect(validateLocalCommand({ ...registered, timeoutMs: 1_200_000 }).timeoutMs).toBe(1_200_000)
  for (const timeoutMs of [0, 999, 1_200_001, -1, 1.5, '90000']) {
    expect(() => validateLocalCommand({ ...registered, timeoutMs })).toThrow('INVALID_COMMAND')
  }
  expect(() => CommandRunInputSchema.parse({ command: 'build', timeoutMs: 900_000 })).toThrow()
})

test('执行器可运行设置独立时限的登记命令', async () => {
  const w = workspace()
  w.commands = [
    {
      ...registered,
      timeoutMs: 1200,
      args: ['slow.cjs'],
    },
  ]
  await fs.writeFile(
    path.join(root, 'slow.cjs'),
    'setTimeout(() => process.stdout.write("slow-ok"), 100)',
  )
  await expect(runCheckedCommand(w, { command: registered.id })).resolves.toMatchObject({
    exitCode: 0,
    output: 'slow-ok',
  })
})

test('三档命令策略、登记项匹配和安全拒绝使用同一入口', () => {
  const normal = { executable: 'node', args: ['--version'] }
  const builtin = { executable: 'pnpm', args: ['run', 'test'] }
  const alias = { executable: 'pnpm', args: ['test'] }
  const custom = { executable: registered.executable, args: registered.args }
  for (const input of [normal, builtin, alias, custom, { command: 'test' }]) {
    expect(() => commandDecision(workspace('deny'), input)).toThrow('POLICY_DENIED')
  }
  expect(commandDecision(workspace('approval'), builtin)).toMatchObject({
    source: 'builtin',
    requiresApproval: false,
  })
  expect(commandDecision(workspace('approval'), alias)).toMatchObject({
    source: 'builtin',
    requiresApproval: false,
  })
  expect(commandDecision(workspace('approval'), custom)).toMatchObject({
    source: 'custom',
    requiresApproval: false,
  })
  expect(commandDecision(workspace('approval'), normal)).toMatchObject({
    source: 'temporary',
    requiresApproval: true,
  })
  expect(commandDecision(workspace('allow'), normal)).toMatchObject({
    source: 'temporary',
    requiresApproval: false,
  })
  expect(
    commandDecision(workspace('allow'), { executable: 'pnpm', args: ['run', 'dev'] })
      .requiresApproval,
  ).toBe(false)
  expect(
    commandDecision(workspace('approval'), { executable: 'pnpm', args: ['run', 'test', '--watch'] })
      .requiresApproval,
  ).toBe(true)
  expect(
    commandDecision(workspace('allow'), { executable: 'node', args: ['-e', '1+1'] }),
  ).toMatchObject({ risk: { level: 'normal' }, requiresApproval: false })
  for (const policy of ['approval', 'allow'] as const) {
    const w = workspace(policy)
    w.commands = [
      ...w.commands!,
      { id: 'risk', name: '高风险', executable: 'chmod', args: ['600', 'demo.txt'] },
    ]
    expect(commandDecision(w, { command: 'risk' })).toMatchObject({
      risk: { level: 'high' },
      requiresApproval: policy === 'approval',
    })
    expect(() => commandDecision(w, { executable: 'rm', args: ['-rf', '/'] })).toThrow(
      'COMMAND_SAFETY_DENIED',
    )
    expect(() => commandDecision(w, { executable: 'format.com', args: ['C:'] })).toThrow(
      'COMMAND_SAFETY_DENIED',
    )
    w.commands.push({ id: 'blocked', name: '危险登记项', executable: 'rm', args: ['-rf', '/'] })
    expect(() => commandDecision(w, { command: 'blocked' })).toThrow('COMMAND_SAFETY_DENIED')
    expect(() => commandDecision(w, { executable: 'chmod', args: ['-R', '777', '/'] })).toThrow(
      'COMMAND_SAFETY_DENIED',
    )
  }
})

test('只读查询、项目脚本和脚本参数由工作区权限决定', () => {
  const operations = [
    { executable: 'chmod', args: ['--version'] },
    { executable: 'chown', args: ['--help'] },
    { executable: 'systemctl', args: ['--type', 'service', 'status', 'example.service'] },
    { executable: 'reg', args: ['query', 'HKCU'] },
    { executable: 'icacls', args: ['example.txt', '/verify'] },
    { executable: 'sc', args: ['query', 'example'] },
    { executable: 'node', args: ['--check', 'app.js'] },
    { executable: 'python3', args: ['-m', 'pytest', '-p', 'plugin'] },
    { executable: 'npm', args: ['config', 'get', 'registry'] },
    { executable: 'curl', args: ['--version'] },
    { executable: 'systemctl', args: ['list-timers', '--all'] },
    { executable: 'systemctl', args: ['cat', 'example.service'] },
    { executable: 'sc', args: ['qfailure', 'example'] },
    { executable: 'reg', args: ['compare', 'HKCU\\Example', 'HKCU\\Other'] },
    { executable: 'icacls', args: ['example.txt', '/T', '/C'] },
    { executable: 'npm', args: ['config', '--help'] },
    { executable: 'npx', args: ['--no-install', 'eslint', 'src'] },
  ]
  for (const input of operations) {
    expect(commandDecision(workspace('allow'), input).requiresApproval).toBe(false)
    expect(commandDecision(workspace('approval'), input).requiresApproval).toBe(true)
  }
})

test('外部软件包、配置写入和服务变更遵循工作区审批策略', () => {
  const operations = [
    { executable: 'npm', args: ['exec', 'example'] },
    { executable: 'npm', args: ['config', 'set', 'color', 'false'] },
    { executable: 'pnpm', args: ['dlx', 'example'] },
    { executable: 'yarn', args: ['publish'] },
    { executable: 'chown', args: ['demo', 'sample.txt'] },
    { executable: 'icacls', args: ['sample.txt', '/grant:r', 'demo:R'] },
    { executable: 'reg', args: ['delete', 'HKCU\\Example'] },
    { executable: 'systemctl', args: ['restart', 'example.service'] },
    { executable: 'sc', args: ['stop', 'example'] },

    { executable: 'npx', args: ['eslint', 'src'] },
  ]
  for (const input of operations) {
    for (const policy of ['approval', 'allow'] as const) {
      expect(commandDecision(workspace(policy), input)).toMatchObject({
        requiresApproval: policy === 'approval',
      })
      expect(commandDecision(workspace(policy), input).risk.level).toMatch(/^high$/)
    }
    expect(() => commandDecision(workspace('deny'), input)).toThrow('POLICY_DENIED')
  }
})

test('执行器将脚本参数中的命令关键词和符号按原字符串传入', async () => {
  await fs.writeFile(
    path.join(root, 'arguments.cjs'),
    'process.stdout.write(JSON.stringify(process.argv.slice(2)))',
  )
  const scriptArgs = ['-p', 'config', 'a|b&c']
  const w = workspace()
  const request = rpc({ executable: 'node', args: ['arguments.cjs', ...scriptArgs] })
  const result = await execute(w, request)
  expect(result).toMatchObject({ exitCode: 0, output: JSON.stringify(scriptArgs) })
})

test('普通命令在完全允许下自动执行，审批模式需要本机批准', async () => {
  const request = rpc({ executable: 'node', args: ['--version'] })
  const record = jest.fn()
  const info = jest.fn()
  await expect(
    execute(workspace('allow'), request, {
      onCommandExecution: record,
      onCommandExecutionInfo: info,
    }),
  ).resolves.toMatchObject({ exitCode: 0 })
  expect(record).toHaveBeenCalledWith({ executable: 'node', args: ['--version'] })
  expect(info).toHaveBeenCalledWith({ mode: 'automatic', durationMs: expect.any(Number) })
  await expect(execute(workspace('approval'), request)).rejects.toThrow('COMMAND_APPROVAL_REQUIRED')
})

test('完全允许模式自动执行内联脚本', async () => {
  const w = workspace('allow')
  const input = { executable: 'node', args: ['-e', 'console.log(42)'] }
  expect(commandDecision(w, input)).toMatchObject({
    risk: { level: 'normal' },
    requiresApproval: false,
  })
  const info = jest.fn()
  await expect(
    execute(w, { ...rpc(input), notifyApproval: true }, { onCommandExecutionInfo: info }),
  ).resolves.toMatchObject({ exitCode: 0, output: expect.stringContaining('42') })
  expect(info).toHaveBeenCalledWith({ mode: 'automatic', durationMs: expect.any(Number) })
})

test('安全禁止的命令即使传入审批指纹也不能启动', async () => {
  const record = jest.fn()
  await expect(
    execute(workspace('allow'), rpc({ executable: 'rm', args: ['-rf', '/'] }), {
      expectedFingerprint: 'fake-approval',
      onCommandExecution: record,
    }),
  ).rejects.toThrow('COMMAND_SAFETY_DENIED')
  expect(record).not.toHaveBeenCalled()
})

test('自动执行成功或失败均不返回完整通知命令', async () => {
  const w = workspace('allow')
  const audit = jest.fn()
  const info = jest.fn()
  await execute(
    w,
    { ...rpc({ executable: 'node', args: ['--version'] }), notifyApproval: true },
    { onCommandExecution: audit, onCommandExecutionInfo: info },
  )
  expect(info).toHaveBeenLastCalledWith({
    mode: 'automatic',
    durationMs: expect.any(Number),
  })
  await execute(
    w,
    { ...rpc({ command: registered.id }), notifyApproval: true },
    { onCommandExecution: audit, onCommandExecutionInfo: info },
  )
  expect(info).toHaveBeenLastCalledWith({ mode: 'custom', durationMs: expect.any(Number) })
  await fs.writeFile(path.join(root, 'fail.cjs'), 'process.exit(1)')
  w.commands = [{ ...registered, args: ['fail.cjs'] }]
  await expect(
    execute(
      w,
      { ...rpc({ command: registered.id }), notifyApproval: true },
      { onCommandExecution: audit, onCommandExecutionInfo: info },
    ),
  ).rejects.toThrow('COMMAND_EXIT_NONZERO')
  expect(info).toHaveBeenLastCalledWith({
    mode: 'custom',
    durationMs: expect.any(Number),
  })
  expect(JSON.stringify(audit.mock.calls)).not.toContain('fail.cjs')
})

test('普通项目测试失败或超时仍返回执行结果，不携带完整通知命令', async () => {
  const request: RpcRequest = {
    ...rpc({ executable: 'pnpm', args: ['--filter', '@rcm/runtime', 'run', 'test'] }),
    notifyApproval: true,
  }
  const result = { exitCode: 1, output: '测试未通过', truncated: false, timedOut: false }
  const provider = jest.spyOn(commandExecutionProvider, 'run')
  provider.mockResolvedValueOnce(result).mockResolvedValueOnce({ ...result, timedOut: true })
  const info = jest.fn()
  try {
    await expect(
      execute(workspace(), request, { onCommandExecutionInfo: info }),
    ).rejects.toMatchObject({
      message: 'COMMAND_EXIT_NONZERO',
      result: { output: result.output, exitCode: 1 },
    })
    expect(info).toHaveBeenLastCalledWith({
      mode: 'automatic',
      durationMs: expect.any(Number),
    })
    await expect(execute(workspace(), request, { onCommandExecutionInfo: info })).rejects.toThrow(
      'COMMAND_TIMEOUT',
    )
    expect(info).toHaveBeenLastCalledWith({
      mode: 'automatic',
      durationMs: expect.any(Number),
    })
  } finally {
    provider.mockRestore()
  }
})

test('审批执行模式下临时脚本的批准绑定本次参数', async () => {
  const w = workspace('approval')
  const input = { executable: 'node', args: ['-e', 'console.log(42)'] }
  const request = rpc(input)
  const provider = jest.spyOn(commandExecutionProvider, 'run')
  try {
    await expect(execute(w, request)).rejects.toThrow('COMMAND_APPROVAL_REQUIRED')
    expect(provider).not.toHaveBeenCalled()
    const queue = new WriteApprovalQueue()
    const pending = queue.request(request, w)
    expect(queue.list()[0].command?.reason).toContain('工作区策略')
    queue.answer(queue.list()[0].id, true)
    const { resourceHash } = await pending
    await expect(
      execute(w, rpc({ ...input, args: ['-e', 'console.log(43)'] }), {
        expectedFingerprint: resourceHash,
      }),
    ).rejects.toThrow('COMMAND_APPROVAL_REQUIRED')
    expect(provider).not.toHaveBeenCalled()
    await expect(execute(w, request, { expectedFingerprint: resourceHash })).resolves.toMatchObject(
      {
        output: expect.stringContaining('42'),
      },
    )
    expect(provider).toHaveBeenCalledTimes(1)
  } finally {
    provider.mockRestore()
  }
})

test.each([
  ['npm', ['exec', '--no', '--', 'eslint', '--ext', '.vue', 'src/views/openapi'], 'normal'],
  ['pnpm', ['exec', 'eslint', 'src'], 'normal'],
  ['npx', ['eslint', 'src'], 'high'],
  ['node', ['--eval', '1+1'], 'normal'],
  ['python3', ['-Ic', 'print(1)'], 'normal'],
  ['deno', ['eval', '1+1'], 'normal'],
  ['env', ['NODE_ENV=test', 'node', '-e', '1+1'], 'normal'],
  ['node', ['app.js', '--eval', 'text'], 'normal'],
  ['python3', ['-W', 'ignore', 'app.py', '-c'], 'normal'],
  ['custom-tool', ['--version'], 'normal'],
  ['npm', ['run', 'config', '--', 'publish'], 'normal'],
  ['pnpm', ['--filter', 'publish', 'run', 'exec'], 'normal'],
  ['pnpm', ['--filter', 'publish', 'run', 'lint'], 'normal'],
  ['npm', ['publish'], 'high'],
  ['npm', ['install'], 'normal'],
  ['node', ['--version'], 'normal'],
  ['pnpm', ['run', 'lint'], 'normal'],
] as const)('%s %j 分类为 %s', (executable, args, level) => {
  const decision = commandDecision(workspace(), { executable, args: [...args] })
  expect(decision.risk.level).toBe(level)
  expect(decision.requiresApproval).toBe(false)
})

test('动态代码按授权执行，保留路径边界及明确禁止行为', () => {
  const w = workspace('allow')
  expect(commandDecision(w, { executable: 'bun', args: ['eval', '1+1'] })).toMatchObject({
    risk: { level: 'normal' },
    requiresApproval: false,
  })
  expect(commandDecision(w, { executable: 'bun', args: ['run', 'lint'] })).toMatchObject({
    risk: { level: 'normal' },
    requiresApproval: false,
  })
  expect(commandDecision(w, { executable: 'NODE.EXE', args: ['--version'] })).toMatchObject({
    risk: { level: 'normal' },
  })
  // 参数看起来像其他命令的关键词时，不改变实际子命令的风险。
  expect(
    commandDecision(w, { executable: 'pnpm', args: ['--filter', 'publish', 'run', 'lint'] }),
  ).toMatchObject({
    risk: { level: 'normal' },
  })
  for (const input of [
    { executable: './node', args: ['--version'] },
    { executable: './dd', args: ['--version'] },
    { executable: 'find', args: ['.', '-delete'] },
    { executable: 'systemctl', args: ['poweroff'] },
  ]) {
    expect(() => commandDecision(w, input)).toThrow('COMMAND_SAFETY_DENIED')
  }
})

test.each([
  ['cat', ['README.md']],
  ['ls', ['.']],
  ['rg', ['needle', 'src']],
  ['find', ['src', '-name', '*.ts']],
  ['git', ['status']],
  ['git', ['shortlog', '-sn']],
  ['git', ['reflog']],
  ['git', ['describe', '--tags']],
  ['git', ['check-ignore', 'test.txt']],
  ['pnpm', ['exec', 'cat', 'README.md']],
])('通用查询 %s %j 按工作区授权执行', (executable, args) => {
  expect(commandDecision(workspace('allow'), { executable, args }).requiresApproval).toBe(false)
  expect(commandDecision(workspace('approval'), { executable, args }).requiresApproval).toBe(true)
})

test.each([
  ['mkdir', ['src/new']],
  ['touch', ['demo.txt']],
  ['cp', ['a', 'b']],
  ['mv', ['a', 'b']],
  ['rm', ['demo.txt']],
  ['sed', ['-i', 's/a/b/', 'demo.txt']],
  ['rimraf', ['output']],
  ['env', ['cat', 'README.md']],
  ['busybox', ['rm', 'demo.txt']],
  ['git', ['add', 'README.md']],
  ['git', ['commit', '-m', 'test']],
  ['git', ['push']],
  ['git', ['restore', 'README.md']],
  ['git', ['stash', 'pop']],
  ['git', ['reset', '--hard']],
])('直接修改或显式执行器 %s %j 遵循审批策略', (executable, args) => {
  for (const policy of ['allow', 'approval'] as const)
    expect(commandDecision(workspace(policy), { executable, args }).requiresApproval).toBe(
      policy === 'approval',
    )
})

test.each([
  ['cat', ['.env']],
  ['cat', ['../secret.txt']],
  ['rm', ['-rf', '.']],
  ['rm', ['-rf', '/']],
  ['cp', ['a', '../b']],
  ['git', ['diff', '--', '.env']],
  ['git', ['add', '.env']],
  ['git', ['show', 'HEAD:.env']],
  ['git', ['push', '--mirror']],
  ['git', ['push', '--force']],
  ['git', ['push', '--force-with-lease']],
])('明确危险直接请求 %s %j 硬性拒绝', (executable, args) => {
  expect(() => commandDecision(workspace('allow'), { executable, args })).toThrow(
    'COMMAND_SAFETY_DENIED',
  )
})

test('自动沙箱配置不改变其他领域的审批及禁止策略', () => {
  const w = workspace('allow')
  w.sandboxPolicy = {}
  for (const key of ['fileRead', 'fileWrite', 'gitRead', 'gitWrite'] as const) {
    w.policies[key] = 'approval'
    expect(commandRequiresApproval(w, { command: registered.id })).toBe(true)
    w.policies[key] = 'deny'
    expect(() => commandRequiresApproval(w, { command: registered.id })).toThrow('POLICY_DENIED')
    w.policies[key] = 'allow'
  }
})
