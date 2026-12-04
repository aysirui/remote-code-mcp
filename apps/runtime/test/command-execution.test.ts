import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { CommandRunInputSchema, type RpcRequest } from '@rcm/protocol'

import {
  COMMAND_TIMEOUT_MS,
  commandDecision,
  commandRequiresApproval,
  listCommands,
  resolveCommandRequest,
  runCheckedCommand,
  validateLocalCommand,
} from '../src/operations/command/command-operations'
import { execute } from '../src/operations/executors'
import { WRITE_APPROVAL_TIMEOUT_MS, WriteApprovalQueue } from '../src/requests/write-approvals'
import type { LocalWorkspace } from '../src/workspace/state'

let root: string
const registered = {
  id: 'echo-test',
  name: '输出测试',
  executable: process.execPath,
  args: ['-e', 'process.stdout.write("registered-ok")'],
}
const workspace = (command: 'deny' | 'approval' | 'allow' = 'allow'): LocalWorkspace => ({
  id: 'test-workspace',
  name: '测试工作区',
  root,
  enabled: true,
  permissions: { read: true, write: true },
  policies: { file: 'allow', git: 'allow', command },
  commands: [registered],
})
const rpc = (payload: unknown): RpcRequest => ({
  kind: 'request',
  version: 1,
  id: 'test-request',
  workspaceId: 'test-workspace',
  operation: 'command.run',
  payload,
  deadlineAt: Date.now() + 10000,
})
const temporary = () => ({
  executable: process.execPath,
  args: ['-e', 'process.stdout.write("temporary-ok")'],
})
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'rcm-command-'))
})
afterEach(async () => {
  jest.useRealTimers()
  await fs.rm(root, { recursive: true, force: true })
})

test('内置和白名单命令在两种允许策略下免审批，未登记的动态代码强制审批', () => {
  for (const command of ['build', 'pnpm-lint', 'npm-lint', registered.id]) {
    expect(commandRequiresApproval(workspace('allow'), { command })).toBe(false)
    expect(commandRequiresApproval(workspace('approval'), { command })).toBe(false)
  }
  expect(commandRequiresApproval(workspace('allow'), temporary())).toBe(true)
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
  await execute(workspace(), rpc({ command: registered.id }), undefined, record)
  expect(record).toHaveBeenCalledWith({ executable: 'node', args: ['[已隐藏]', '[已隐藏]'] })
  record.mockClear()
  await expect(execute(workspace('approval'), rpc(temporary()), undefined, record)).rejects.toThrow(
    'COMMAND_APPROVAL_REQUIRED',
  )
  expect(record).not.toHaveBeenCalled()
})

test('高风险临时命令必须先审批，展示完整命令和工作目录，批准只消费一次', async () => {
  const w = workspace()
  const request = rpc(temporary())
  await expect(execute(w, request)).rejects.toThrow('COMMAND_APPROVAL_REQUIRED')
  const queue = new WriteApprovalQueue()
  const pending = queue.request(request, w)
  const [item] = queue.list()
  expect(item.command).toMatchObject({
    cwd: root,
    registered: false,
  })
  expect(item.command?.text).toContain(
    temporary()
      .args.map((arg) => JSON.stringify(arg))
      .at(-1),
  )
  expect(queue.answer(item.id, true)).toBe(true)
  expect(queue.answer(item.id, true)).toBe(false)
  const decision = await pending
  expect(decision.approved).toBe(true)
  await expect(execute(w, request, decision.resourceHash)).resolves.toMatchObject({
    exitCode: 0,
    output: 'temporary-ok',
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
  await expect(execute(w, request, resourceHash)).resolves.toMatchObject({
    output: 'registered-ok',
  })
  const changed = { ...w, commands: [{ ...registered, args: ['--version'] }] }
  await expect(execute(changed, request, resourceHash)).rejects.toThrow('COMMAND_APPROVAL_REQUIRED')
  await expect(
    execute(w, rpc({ ...temporary(), args: ['--version'] }), resourceHash),
  ).rejects.toThrow('COMMAND_APPROVAL_REQUIRED')
})

test('deny 和只读权限不能被本机审批指纹绕过', async () => {
  const queue = new WriteApprovalQueue()
  const request = rpc(temporary())
  const pending = queue.request(request, workspace())
  queue.answer(queue.list()[0].id, true)
  const { resourceHash } = await pending
  await expect(execute(workspace('deny'), request, resourceHash)).rejects.toThrow('POLICY_DENIED')
  await expect(
    execute({ ...workspace(), permissions: { read: true, write: false } }, request, resourceHash),
  ).rejects.toThrow('PERMISSION_DENIED')
})

test.each(['拒绝', '超时', '断线', '撤销'] as const)(
  '%s 后临时命令未获得执行授权',
  async (action) => {
    jest.useFakeTimers()
    const queue = new WriteApprovalQueue()
    const request = rpc(temporary())
    const w = workspace()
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
    await expect(execute(w, request, decision.resourceHash)).rejects.toThrow(
      'COMMAND_APPROVAL_REQUIRED',
    )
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

test('命令保持参数数组语义，空格、引号与控制符按原样传递', async () => {
  const args = ['space value', '"quoted"', 'a&b', '%PATH%', 'a|b', '']
  const w = workspace()
  const request = rpc({
    executable: process.execPath,
    args: ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', '--', ...args],
  })
  const queue = new WriteApprovalQueue()
  const pending = queue.request(request, w)
  queue.answer(queue.list()[0].id, true)
  const { resourceHash } = await pending
  await expect(execute(w, request, resourceHash)).resolves.toMatchObject({
    exitCode: 0,
    output: JSON.stringify(args),
  })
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
      args: ['-e', 'setTimeout(() => process.stdout.write("slow-ok"), 100)'],
    },
  ]
  await expect(runCheckedCommand(w, { command: registered.id })).resolves.toMatchObject({
    exitCode: 0,
    output: 'slow-ok',
  })
})

test('三档命令策略、精确白名单、强制审批和安全禁止使用同一决策入口', () => {
  const normal = { executable: 'node', args: ['--version'] }
  const builtin = { executable: 'pnpm', args: ['run', 'test'] }
  const alias = { executable: 'pnpm', args: ['test'] }
  const whitelist = { executable: registered.executable, args: registered.args }
  for (const input of [normal, builtin, alias, whitelist, { command: 'test' }]) {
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
  expect(commandDecision(workspace('approval'), whitelist)).toMatchObject({
    source: 'allowlist',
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
    commandDecision(workspace('allow'), { executable: 'node', args: ['-e', '1+1'] })
      .requiresApproval,
  ).toBe(true)
  for (const policy of ['approval', 'allow'] as const) {
    const w = workspace(policy)
    w.commands = [
      ...w.commands!,
      { id: 'risk', name: '高风险', executable: 'chmod', args: ['600', 'demo.txt'] },
    ]
    expect(commandDecision(w, { command: 'risk' }).requiresApproval).toBe(true)
    expect(() => commandDecision(w, { executable: 'rm', args: ['-rf', '/'] })).toThrow(
      'COMMAND_SAFETY_DENIED',
    )
    expect(() => commandDecision(w, { executable: 'format.com', args: ['C:'] })).toThrow(
      'COMMAND_SAFETY_DENIED',
    )
    w.commands.push({ id: 'blocked', name: '危险登记项', executable: 'rm', args: ['-rf', '/'] })
    expect(() => commandDecision(w, { command: 'blocked' })).toThrow('COMMAND_SAFETY_DENIED')
  }
})

test('普通命令在完全允许下自动执行，审批模式需要本机批准', async () => {
  const request = rpc({ executable: 'node', args: ['--version'] })
  const record = jest.fn()
  const info = jest.fn()
  await expect(
    execute(workspace('allow'), request, undefined, record, undefined, info),
  ).resolves.toMatchObject({ exitCode: 0 })
  expect(record).toHaveBeenCalledWith({ executable: 'node', args: ['--version'] })
  expect(info).toHaveBeenCalledWith({ mode: 'automatic', durationMs: expect.any(Number) })
  await expect(execute(workspace('approval'), request)).rejects.toThrow('COMMAND_APPROVAL_REQUIRED')
})

test('安全禁止的命令即使传入审批指纹也不能启动', async () => {
  const record = jest.fn()
  await expect(
    execute(
      workspace('allow'),
      rpc({ executable: 'rm', args: ['--version'] }),
      'fake-approval',
      record,
    ),
  ).rejects.toThrow('COMMAND_SAFETY_DENIED')
  expect(record).not.toHaveBeenCalled()
})

test('仅启用通知时返回完整命令，可信成功不传完整参数，失败仍传', async () => {
  const w = workspace('allow')
  const audit = jest.fn()
  const info = jest.fn()
  await execute(
    w,
    { ...rpc({ executable: 'node', args: ['--version'] }), notifyApproval: true },
    undefined,
    audit,
    undefined,
    info,
  )
  expect(info).toHaveBeenLastCalledWith({
    mode: 'automatic',
    durationMs: expect.any(Number),
    commandText: 'node --version',
  })
  await execute(
    w,
    { ...rpc({ command: registered.id }), notifyApproval: true },
    undefined,
    audit,
    undefined,
    info,
  )
  expect(info).toHaveBeenLastCalledWith({ mode: 'allowlist', durationMs: expect.any(Number) })
  w.commands = [{ ...registered, args: ['-e', 'process.exit(1)'] }]
  await expect(
    execute(
      w,
      { ...rpc({ command: registered.id }), notifyApproval: true },
      undefined,
      audit,
      undefined,
      info,
    ),
  ).rejects.toThrow('COMMAND_EXIT_NONZERO')
  expect(info).toHaveBeenLastCalledWith({
    mode: 'allowlist',
    durationMs: expect.any(Number),
    commandText: expect.stringContaining('process.exit(1)'),
  })
  expect(JSON.stringify(audit.mock.calls)).not.toContain('process.exit(1)')
})
