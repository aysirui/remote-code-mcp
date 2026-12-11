import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import type { RpcRequest } from '@rcm/protocol'

import { commandDecision } from '../src/operations/command/approval/policy'
import { parseProjectScript } from '../src/operations/command/risk/analysis/script-analyzer'
import { nativeRisk } from '../src/operations/command/risk/profiles/native'
import { runCheckedCommand } from '../src/operations/command/tools/run'
import { verifyApprovalResource } from '../src/requests/approval-verification'
import { WriteApprovalQueue } from '../src/requests/write-approvals'
import type { LocalWorkspace } from '../src/workspace/state'

let root: string

/** 使用实际文件系统、包清单及可执行 Node CLI，验证分析与执行入口一致。 */
const workspace = (
  command: 'allow' | 'approval' | 'deny' = 'allow',
  dir = root,
): LocalWorkspace => ({
  id: 'project',
  name: '项目',
  root: dir,
  enabled: true,
  policies: { fileRead: 'allow', fileWrite: 'allow', gitRead: 'allow', gitWrite: 'allow', command },
})

const request = (payload: unknown): RpcRequest => ({
  kind: 'request',
  version: 2,
  id: 'request',
  operation: 'command.run',
  workspaceId: 'project',
  deadlineAt: Date.now() + 60_000,
  payload,
})

async function manifest(dir: string, data: Record<string, unknown>) {
  await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify(data))
}

/** 创建小型真实 CLI 文件，避免测试依赖联网安装或启动第三方工具。 */
async function tool(dir: string, packageName: string, bin: string) {
  const folder = path.join(dir, 'node_modules', packageName)
  await fs.mkdir(folder, { recursive: true })
  await manifest(folder, { name: packageName, version: '1.0.0', bin: { [bin]: 'cli.cjs' } })
  const entry = path.join(folder, 'cli.cjs')
  await fs.writeFile(
    entry,
    'process.stdout.write(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }))',
  )
  return entry
}

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rcm-project-risk-')))
  await manifest(root, {
    name: 'fixture',
    devDependencies: { 'vue-tsc': '1.0.0', eslint: '1.0.0', vite: '1.0.0' },
    scripts: { verify: 'eslint . && vue-tsc --noEmit', build: 'vite build --mode publish' },
  })
  await tool(root, 'vue-tsc', 'vue-tsc')
  await tool(root, 'eslint', 'eslint')
  await tool(root, 'vite', 'vite')
})

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

test.each([
  { executable: 'vue-tsc', args: ['--noEmit', '-p', 'tsconfig.json'] },
  { executable: 'vue-tsc', args: ['--noEmit', '--pretty', 'false'] },
  { executable: 'pnpm', args: ['exec', 'vue-tsc', '--noEmit', '--pretty', 'false'] },
  { executable: 'pnpm', args: ['exec', 'vue-tsc', '--noEmit'] },
  { executable: 'npm', args: ['exec', '--no', '--', 'vue-tsc', '--noEmit'] },
  { executable: 'npx', args: ['--no-install', 'vue-tsc', '--noEmit'] },
  { executable: 'npx', args: ['vue-tsc', '--noEmit'] },
])('已安装的开发工具使用固定本地入口，不调用下载包装器：%j', async (input) => {
  const decision = commandDecision(workspace(), input)
  expect(decision.risk.level).toBe('normal')
  expect(decision.requiresApproval).toBe(false)
  expect(decision.target.executable).toBe(process.execPath)
  expect(decision.target.args[0]).toBe(path.join(root, 'node_modules', 'vue-tsc', 'cli.cjs'))
  expect(commandDecision(workspace('approval'), input).requiresApproval).toBe(true)
  expect(() => commandDecision(workspace('deny'), input)).toThrow('POLICY_DENIED')
  const result = await runCheckedCommand(workspace(), input)
  expect(result.exitCode).toBe(0)
  expect(JSON.parse(result.output)).toEqual({ args: decision.target.args.slice(1), cwd: root })
})

test('同名 shim 不会替代经过核验的 package.json bin 入口', async () => {
  const bin = path.join(root, 'node_modules', '.bin')
  await fs.mkdir(bin)
  await fs.writeFile(path.join(bin, 'vue-tsc'), '不应执行此入口')
  await fs.writeFile(path.join(bin, 'vue-tsc.cmd'), '不应执行此入口')
  const result = await runCheckedCommand(workspace(), { executable: 'vue-tsc', args: ['--noEmit'] })
  expect(JSON.parse(result.output).args).toEqual(['--noEmit'])
})

test('缺失、未声明、身份不匹配或 bin 越界的工具不会获得自动执行权限', async () => {
  const w = workspace()
  const input = { executable: 'vue-tsc', args: ['--noEmit'] }
  await fs.rm(path.join(root, 'node_modules', 'vue-tsc'), { recursive: true })
  expect(commandDecision(w, input).risk.level).toBe('unknown')
  expect(commandDecision(w, { executable: 'npx', args: ['vue-tsc'] }).risk.level).toBe('high')
  await tool(root, 'vue-tsc', 'vue-tsc')
  await manifest(path.join(root, 'node_modules', 'vue-tsc'), {
    name: 'different-package',
    bin: 'cli.cjs',
  })
  expect(commandDecision(w, input).risk.level).toBe('unknown')
  await manifest(path.join(root, 'node_modules', 'vue-tsc'), {
    name: 'vue-tsc',
    bin: { 'vue-tsc': '../../outside.cjs' },
  })
  await fs.writeFile(path.join(root, 'outside.cjs'), 'process.stdout.write("outside")')
  expect(commandDecision(w, input).risk.level).toBe('unknown')
  await tool(root, 'custom-tool', 'custom-tool')
  expect(commandDecision(w, { executable: 'custom-tool', args: [] }).risk.level).toBe('unknown')
})

test('参数按行为区分，正常写入项目和风险选项分别处理', () => {
  const w = workspace()
  for (const input of [
    { executable: 'eslint', args: ['src', '--fix'] },
    { executable: 'vite', args: ['build', '--mode', 'publish'] },
    { executable: 'vue-tsc', args: ['--noEmit', '--outDir', 'dist'] },
  ])
    expect(commandDecision(w, input).risk.level).toBe('normal')
  for (const input of [
    { executable: 'eslint', args: ['--plugin', 'custom'] },
    { executable: 'vue-tsc', args: ['--outDir', '../outside'] },
    { executable: 'vue-tsc', args: ['--project=C:\\outside\\tsconfig.json'] },
    { executable: 'vue-tsc', args: ['@arguments.txt'] },
    { executable: 'node', args: ['-e', '1+1'] },
  ])
    expect(commandDecision(w, input).risk.level).toBe('unknown')
  expect(commandDecision(w, { executable: 'pnpm', args: ['dlx', 'unknown-tool'] }).risk.level).toBe(
    'high',
  )
})

test('自定义脚本按实际定义分析，钩子、循环及无法解析的语义不会被名称覆盖', async () => {
  const w = workspace()
  const input = { executable: 'pnpm', args: ['run', 'verify'] }
  expect(commandDecision(w, input).risk.level).toBe('normal')
  expect(commandDecision(w, { executable: 'pnpm', args: ['run', 'build'] }).risk.level).toBe(
    'normal',
  )
  const base = { devDependencies: { 'vue-tsc': '1.0.0' } }
  await manifest(root, {
    ...base,
    scripts: { verify: 'vue-tsc --noEmit', preverify: 'pnpm install' },
  })
  expect(commandDecision(w, input).risk.level).toBe('high')
  await manifest(root, { ...base, scripts: { verify: 'pnpm run verify' } })
  expect(commandDecision(w, input).risk).toMatchObject({
    level: 'unknown',
    ruleId: 'PROJECT_SCRIPT_CYCLE',
  })
  await manifest(root, { ...base, scripts: { verify: 'vue-tsc --noEmit | another-tool' } })
  expect(commandDecision(w, input).risk.level).toBe('unknown')
  await manifest(root, { ...base, scripts: { verify: 'vue-tsc --noEmit && rm -rf /' } })
  expect(() => commandDecision(w, input)).toThrow('COMMAND_SAFETY_DENIED')
  expect(() =>
    commandDecision(w, { executable: 'pnpm', args: ['exec', 'rm', '-rf', '/'] }),
  ).toThrow('COMMAND_SAFETY_DENIED')
})

test('第三方语法树识别条件连接、引号、环境变量及复杂节点，按实际 Shell 方言保守处理', () => {
  for (const platform of ['win32', 'linux'] as const) {
    expect(
      parseProjectScript(
        'eslint "src with spaces" && vue-tsc --noEmit --pretty false || exit 1',
        platform,
      ),
    ).toEqual({
      uncertain: false,
      commands: [
        { args: ['eslint', 'src with spaces'], env: [] },
        { args: ['vue-tsc', '--noEmit', '--pretty', 'false'], env: [] },
        { args: ['exit', '1'], env: [] },
      ],
    })
    expect(parseProjectScript('eslint . > lint.log', platform)?.uncertain).toBe(true)
    expect(parseProjectScript('eslint . | prettier', platform)).toMatchObject({
      uncertain: true,
      commands: [{ args: ['eslint', '.'] }, { args: ['prettier'] }],
    })
    expect(parseProjectScript('vite build --mode $MODE', platform)?.uncertain).toBe(true)
    expect(parseProjectScript('eslint "unclosed', platform)).toBeUndefined()
    expect(parseProjectScript('eslint . &', platform)?.uncertain).toBe(true)
  }
  expect(parseProjectScript('NODE_ENV=production vite build', 'linux')).toMatchObject({
    uncertain: false,
    commands: [{ args: ['vite', 'build'], env: [{ name: 'NODE_ENV', value: 'production' }] }],
  })
  expect(parseProjectScript('NODE_ENV=production vite build', 'win32')?.uncertain).toBe(true)
  expect(parseProjectScript('eslint .; vue-tsc --noEmit', 'win32')).toBeUndefined()
  expect(parseProjectScript('eslint .; vue-tsc --noEmit', 'linux')?.commands).toHaveLength(2)
})

test('成熟解析器识别的子命令仍由 RCM 决策，复杂节点不会遮盖明确风险', async () => {
  const deps = { 'vue-tsc': '1.0.0', eslint: '1.0.0', vite: '1.0.0', 'cross-env': '1.0.0' }
  await tool(root, 'cross-env', 'cross-env')
  const input = { executable: 'pnpm', args: ['run', 'verify'] }
  const w = workspace()
  const classify = async (script: string) => {
    await manifest(root, { devDependencies: deps, scripts: { verify: script } })
    return commandDecision(w, input).risk.level
  }
  expect(
    await classify('eslint "src with spaces" && vue-tsc --noEmit --pretty false || exit 1'),
  ).toBe('normal')
  expect(await classify('cross-env NODE_ENV=production vite build')).toBe('normal')
  expect(await classify('cross-env NODE_OPTIONS=custom vite build')).toBe('unknown')
  expect(await classify('NODE_ENV=production vite build')).toBe(
    process.platform === 'win32' ? 'unknown' : 'normal',
  )
  await expect(classify('eslint . > lint.log')).rejects.toThrow('FILE_TOOL_REQUIRED')
  expect(await classify('eslint . | pnpm publish')).toBe('high')
  await expect(classify('eslint . || rm -rf /')).rejects.toThrow('COMMAND_SAFETY_DENIED')
  await expect(classify('eslint . | rm -rf /')).rejects.toThrow('COMMAND_SAFETY_DENIED')
  expect(await classify('vite build --mode $MODE')).toBe('unknown')
  expect(await classify('cross-env-shell NODE_ENV=production vite build')).toBe('unknown')
  await manifest(root, {
    devDependencies: { vite: '1.0.0' },
    scripts: { verify: 'cross-env NODE_ENV=production vite build' },
  })
  expect(commandDecision(w, input).risk.level).toBe('unknown')
})

test('明确的 Monorepo 选择器支持单项目固定入口，多项目脚本检查全部成员', async () => {
  await manifest(root, {
    name: 'root',
    workspaces: ['packages/*'],
    devDependencies: { 'vue-tsc': '1.0.0' },
  })
  const child = path.join(root, 'packages', 'app')
  const second = path.join(root, 'packages', 'other')
  await fs.mkdir(child, { recursive: true })
  await fs.mkdir(second, { recursive: true })
  await manifest(child, { name: '@demo/app', scripts: { check: 'vue-tsc --noEmit' } })
  await manifest(second, { name: '@demo/other', scripts: { check: 'vue-tsc --noEmit' } })
  const w = workspace()
  const input = {
    executable: 'pnpm',
    args: ['--filter', '@demo/app', 'exec', 'vue-tsc', '--noEmit'],
  }
  const decision = commandDecision(w, input)
  expect(decision.risk.level).toBe('normal')
  expect(decision.target.cwd).toBe(child)
  const actual = await runCheckedCommand(w, input)
  expect(JSON.parse(actual.output).cwd).toBe(child)
  const all = { executable: 'pnpm', args: ['-r', 'run', 'check'] }
  expect(commandDecision(w, all).risk.level).toBe('normal')
  await manifest(second, { name: '@demo/other', scripts: { check: 'pnpm publish' } })
  expect(commandDecision(w, all).risk.level).toBe('high')
  expect(
    commandDecision(w, { executable: 'pnpm', args: ['--filter', '@demo/*', 'exec', 'vue-tsc'] })
      .risk.level,
  ).toBe('unknown')
})

test('审批后的工具入口或项目脚本发生变化时，原审批不能消费新资源', async () => {
  const w = workspace('approval')
  const req = request({ executable: 'vue-tsc', args: ['--noEmit'] })
  const queue = new WriteApprovalQueue()
  const pending = queue.request(req, w)
  queue.answer(queue.list()[0].id, true)
  const approval = await pending
  await fs.writeFile(
    path.join(root, 'node_modules', 'vue-tsc', 'cli.cjs'),
    'process.stdout.write("changed")',
  )
  await expect(verifyApprovalResource(w, req, approval.resourceHash)).rejects.toThrow(
    'APPROVAL_RESOURCE_CHANGED',
  )
  await expect(
    runCheckedCommand(
      w,
      req.payload as { executable: string; args: string[] },
      approval.resourceHash,
    ),
  ).rejects.toThrow('COMMAND_APPROVAL_REQUIRED')
  const scriptReq = request({ executable: 'pnpm', args: ['run', 'verify'] })
  const scriptApproval = queue.request(scriptReq, w)
  queue.answer(queue.list()[0].id, true)
  const scriptHash = (await scriptApproval).resourceHash
  await manifest(root, { scripts: { verify: 'pnpm install' } })
  await expect(verifyApprovalResource(w, scriptReq, scriptHash)).rejects.toThrow(
    'APPROVAL_RESOURCE_CHANGED',
  )
})

test('原生工具按照实际动作而非参数关键词分类', () => {
  expect(nativeRisk('go', ['test', './...', '-run', 'publish'])?.level).toBe('normal')
  expect(nativeRisk('go', ['test', '-exec=helper'])?.level).toBe('unknown')
  expect(nativeRisk('cargo', ['check'])?.level).toBe('normal')
  expect(nativeRisk('cargo', ['publish'])?.level).toBe('high')
  expect(nativeRisk('mvn', ['-q', 'clean', 'verify'])?.level).toBe('normal')
  expect(nativeRisk('mvn', ['test', 'deploy'])?.level).toBe('high')
  expect(nativeRisk('gradle', ['-I', 'custom.gradle', 'test'])?.level).toBe('unknown')
})

test('预定义脚本信任已声明的本地依赖，不绑定工具名称或构建目录', async () => {
  await manifest(root, {
    devDependencies: { rimraf: '1.0.0', 'custom-tool': '1.0.0' },
    scripts: {
      clean: 'rimraf output',
      'direct-read': 'cat README.md',
      'direct-write': 'echo hello > output.txt',
      'direct-delete': 'rm output.txt',
      'clean:custom': 'rimraf public/build .output',
      verify: 'custom-tool artifacts',
      outside: 'rimraf ../outside',
      missing: 'missing-tool output',
      dangerous: 'rimraf /',
      root: 'rimraf .',
      hooked: 'custom-tool output',
      prehooked: 'pnpm publish',
    },
  })
  await tool(root, 'rimraf', 'rimraf')
  await tool(root, 'custom-tool', 'custom-tool')
  const decide = (
    name: string,
    args: string[] = [],
    policy: 'allow' | 'approval' | 'deny' = 'allow',
  ) => commandDecision(workspace(policy), { executable: 'pnpm', args: ['run', name, ...args] })
  for (const name of ['direct-read', 'direct-write', 'direct-delete'])
    expect(() => decide(name)).toThrow('FILE_TOOL_REQUIRED')
  for (const name of ['clean', 'clean:custom', 'verify'])
    expect(decide(name).requiresApproval).toBe(false)
  for (const name of ['missing', 'hooked']) expect(decide(name).requiresApproval).toBe(true)
  for (const name of ['outside', 'dangerous', 'root'])
    expect(() => decide(name)).toThrow('COMMAND_SAFETY_DENIED')
  expect(() => decide('clean', ['other'])).toThrow('FILE_TOOL_REQUIRED')
  expect(decide('clean', [], 'approval').requiresApproval).toBe(true)
  expect(() => decide('clean', [], 'deny')).toThrow('POLICY_DENIED')
  expect(() => commandDecision(workspace(), { executable: 'rimraf', args: ['output'] })).toThrow(
    'FILE_TOOL_REQUIRED',
  )
  expect(
    commandDecision(workspace(), { executable: 'custom-tool', args: ['artifacts'] })
      .requiresApproval,
  ).toBe(true)
  await fs.rm(path.join(root, 'node_modules', 'custom-tool'), { recursive: true })
  expect(decide('verify').requiresApproval).toBe(true)
})

test('项目声明的 Node 运行模式与 CLI 入口不因普通追加参数丢失信任', async () => {
  const deps = { jest: '1.0.0', 'custom-tool': '1.0.0' }
  await tool(root, 'jest', 'jest')
  await tool(root, 'custom-tool', 'custom-tool')
  await manifest(root, {
    devDependencies: deps,
    scripts: {
      test: 'node --no-warnings --experimental-vm-modules ./node_modules/jest/cli.cjs --runInBand',
      plain: 'node ./node_modules/jest/cli.cjs',
      builtin: 'node --experimental-strip-types --test',
      custom: 'node --no-warnings ./node_modules/custom-tool/cli.cjs',
      missingEntry: 'node --no-warnings',
      unknownOption: 'node --unknown-option ./node_modules/jest/cli.cjs',
      loader: 'node --import ./loader.mjs ./node_modules/jest/cli.cjs',
      wrongEntry: 'node --no-warnings ./node_modules/jest/other.cjs',
    },
  })
  await fs.writeFile(path.join(root, 'node_modules', 'jest', 'other.cjs'), '')
  const decide = (
    name: string,
    args: string[] = [],
    policy: 'allow' | 'approval' | 'deny' = 'allow',
  ) => commandDecision(workspace(policy), { executable: 'pnpm', args: ['run', name, ...args] })
  const ordinary = ['--runTestsByPath', 'test/example.test.ts', '--silent', '--bail']
  for (const name of ['test', 'plain']) {
    expect(decide(name).requiresApproval).toBe(false)
    expect(decide(name, ordinary).requiresApproval).toBe(false)
    expect(decide(name, ordinary, 'approval').requiresApproval).toBe(true)
    expect(() => decide(name, ordinary, 'deny')).toThrow('POLICY_DENIED')
    for (const args of [
      ['--config', 'other.config.js'],
      ['--testEnvironment=custom'],
      ['--setupFilesAfterEnv', 'setup.cjs'],
      ['--reporters=custom'],
      ['--runTestsByPath', '../outside.test.ts'],
      ['--require', 'extra.cjs'],
      ['--silent; echo changed'],
    ])
      expect(decide(name, args).requiresApproval).toBe(true)
  }
  expect(decide('builtin', ['test/example.test.js']).requiresApproval).toBe(false)
  expect(decide('builtin', ['--test-reporter=custom']).requiresApproval).toBe(true)
  expect(decide('custom').requiresApproval).toBe(false)
  expect(decide('custom', ['--unknown']).requiresApproval).toBe(true)
  expect(decide('missingEntry', ['./node_modules/jest/cli.cjs']).requiresApproval).toBe(true)
  for (const name of ['unknownOption', 'loader', 'wrongEntry'])
    expect(decide(name, ['--silent']).requiresApproval).toBe(true)

  // 执行计划保留包管理器及原始参数，不改写项目脚本和生命周期。
  expect(decide('test', ['--silent', '--bail']).target.args).toEqual([
    'run',
    'test',
    '--silent',
    '--bail',
  ])
})

test('实际 RCM Monorepo 的常规验收脚本及 Vue 类型检查入口无需审批', async () => {
  const repository = await fs.realpath(path.resolve(__dirname, '../../..'))
  const w = workspace('allow', repository)
  for (const name of ['lint:fix', 'format', 'check', 'test', 'build', 'clean']) {
    const decision = commandDecision(w, { executable: 'pnpm', args: ['run', name] })
    expect({ name, risk: decision.risk, findings: decision.findings }).toMatchObject({
      name,
      risk: { level: 'normal' },
    })
  }
  for (const args of [
    ['test'],
    ['--filter', '@rcm/runtime', 'test'],
    ['--filter', '@rcm/runtime', 'test', '--silent'],
    ['--filter', '@rcm/runtime', 'test', '--bail'],
    [
      '--filter',
      '@rcm/runtime',
      'test',
      '--runTestsByPath',
      'test/operation-dispatch.test.ts',
      'test/executors.test.ts',
      'test/security-hardening.test.ts',
      'test/project-command-risk.test.ts',
      '--silent',
    ],
  ]) {
    const decision = commandDecision(w, { executable: 'pnpm', args })
    expect({ args, risk: decision.risk, findings: decision.findings }).toMatchObject({
      args,
      risk: { level: 'normal' },
    })
    expect(decision.requiresApproval).toBe(false)
  }
  const input = {
    executable: 'pnpm',
    args: ['--filter', '@rcm/runtime', 'exec', 'vue-tsc', '--version'],
  }
  expect(commandDecision(w, input).risk.level).toBe('normal')
  const result = await runCheckedCommand(w, input)
  expect(result.exitCode).toBe(0)
  expect(result.output).toMatch(/Version \d+\.\d+/)
  const typecheck = {
    executable: 'pnpm',
    args: [
      '--filter',
      '@rcm/runtime',
      'exec',
      'vue-tsc',
      '--noEmit',
      '--pretty',
      'false',
      '-p',
      'web/tsconfig.json',
    ],
  }
  expect(commandDecision(w, typecheck).requiresApproval).toBe(false)
  expect((await runCheckedCommand(w, typecheck)).exitCode).toBe(0)
}, 60_000)
