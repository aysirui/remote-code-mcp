import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { commandDecision, commandFingerprint } from '../src/operations/command/approval/policy'
import { runCheckedCommand } from '../src/operations/command/tools/run'
import type { LocalWorkspace } from '../src/workspace/state'

let root: string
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

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rcm-command-policy-')))
})
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

/** 不依赖技术栈、安装状态、项目清单或参数语义；未命中明确规则时按授权处理。 */
test.each([
  { executable: 'vue-tsc', args: ['--noEmit', '--pretty', 'false'] },
  { executable: 'pnpm', args: ['exec', 'vue-tsc', '--noEmit'] },
  { executable: 'pnpm', args: ['--filter', '@rcm/runtime...', 'test'] },
  { executable: 'pnpm', args: ['-r', 'exec', 'tsc', '--noEmit'] },
  { executable: 'pnpm', args: ['-C', 'apps/runtime', 'test'] },
  { executable: 'pnpm', args: ['exec', 'drizzle-kit', 'generate'] },
  { executable: 'pnpm', args: ['install', '--frozen-lockfile'] },
  { executable: 'go', args: ['test', './...'] },
  { executable: 'custom-cli', args: ['--format', 'application/json'] },
  { executable: 'python', args: ['main.py'] },
])('普通临时命令按授权处理：%j', (input) => {
  const allowed = commandDecision(workspace(), input)
  expect(allowed.risk.level).toBe('normal')
  expect(allowed.requiresApproval).toBe(false)
  expect(allowed.target.args).toEqual(input.args)
  expect(allowed.target.cwd).toBe(root)
  expect(commandDecision(workspace('approval'), input).requiresApproval).toBe(true)
  expect(() => commandDecision(workspace('deny'), input)).toThrow('POLICY_DENIED')
})

test('预定义任务保留原包管理器入口及参数，不解析脚本内部行为', async () => {
  await fs.writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({
      scripts: { verify: 'custom-cli --complex-argument', clean: 'rimraf dist' },
    }),
  )
  for (const name of ['verify', 'clean']) {
    const input = { executable: 'pnpm', args: ['run', name] }
    const decision = commandDecision(workspace(), input)
    expect(decision.requiresApproval).toBe(false)
    expect(path.basename(decision.target.executable).toLowerCase()).toMatch(
      /^pnpm(?:\.(?:exe|cmd|bat|com))?$/,
    )
    expect(decision.target.args).toEqual(input.args)
    expect(commandDecision(workspace('approval'), input).requiresApproval).toBe(true)
  }
})

test('内置和登记任务免普通审批，但明确禁止及敏感规则优先', () => {
  const w = workspace('approval')
  w.commands = [
    { id: 'custom-check', name: '自定义检查', executable: 'custom-cli', args: ['--verify'] },
    { id: 'custom-publish', name: '发布', executable: 'npm', args: ['publish'] },
    { id: 'custom-delete', name: '删除', executable: 'rimraf', args: ['dist'] },
  ]
  expect(commandDecision(w, { command: 'test' }).requiresApproval).toBe(false)
  expect(commandDecision(w, { command: 'custom-check' }).requiresApproval).toBe(false)
  expect(commandDecision(w, { command: 'custom-publish' }).requiresApproval).toBe(true)
  expect(commandDecision(w, { command: 'custom-delete' }).requiresApproval).toBe(true)
})

test.each(['fileRead', 'fileWrite', 'gitRead', 'gitWrite'] as const)(
  '%s 限制同时约束登记和临时命令',
  async (key) => {
    const w = workspace()
    const inputs = [{ command: 'test' }, { executable: 'node', args: ['--version'] }]
    w.policies[key] = 'deny'
    for (const input of inputs) {
      expect(() => commandDecision(w, input)).toThrow('POLICY_DENIED')
      await expect(runCheckedCommand(w, input)).rejects.toThrow('POLICY_DENIED')
    }
    w.policies[key] = 'approval'
    for (const input of inputs) {
      expect(commandDecision(w, input).requiresApproval).toBe(true)
      await expect(runCheckedCommand(w, input)).rejects.toThrow('COMMAND_APPROVAL_REQUIRED')
    }
  },
)

test.each(['node_modules', '.pnpm'])('依赖目录 %s 的直接文件操作仍遵循命令权限', (directory) => {
  const input = { executable: 'rimraf', args: [directory + '/geo-check-test'] }
  const allowed = commandDecision(workspace(), input)
  expect(allowed.risk.level).toBe('high')
  expect(allowed.requiresApproval).toBe(false)
  expect(commandDecision(workspace('approval'), input).requiresApproval).toBe(true)
  expect(() => commandDecision(workspace('deny'), input)).toThrow('POLICY_DENIED')
  for (const target of [directory + '/.env', '../' + directory, '.', 'C:/']) {
    expect(() => commandDecision(workspace(), { ...input, args: [target] })).toThrow(
      'COMMAND_SAFETY_DENIED',
    )
  }
})

test('审批指纹仍绑定固定命令及根清单变化', async () => {
  const input = { executable: 'pnpm', args: ['run', 'verify'] }
  await fs.writeFile(path.join(root, 'package.json'), '{"scripts":{"verify":"tool"}}')
  const fingerprint = commandFingerprint(commandDecision(workspace('approval'), input))
  await fs.writeFile(path.join(root, 'package.json'), '{"scripts":{"verify":"another-tool"}}')
  expect(commandFingerprint(commandDecision(workspace('approval'), input))).not.toBe(fingerprint)
  expect(
    commandFingerprint(
      commandDecision(workspace('approval'), { ...input, args: ['run', 'build'] }),
    ),
  ).not.toBe(fingerprint)
})

test('真实 Monorepo 验收命令不再因分析覆盖不足而要求审批', async () => {
  const repository = await fs.realpath(path.resolve(__dirname, '../../..'))
  const w = workspace('allow', repository)
  for (const args of [
    ['test'],
    ['run', 'check'],
    ['run', 'build'],
    ['run', 'clean'],
    ['--filter', '@rcm/runtime', 'test', '--silent'],
    [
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
    ['--filter', '@rcm/server...', 'build'],
  ]) {
    expect(commandDecision(w, { executable: 'pnpm', args }).requiresApproval).toBe(false)
  }
  const result = await runCheckedCommand(w, {
    executable: 'pnpm',
    args: ['--filter', '@rcm/runtime', 'exec', 'vue-tsc', '--version'],
  })
  expect(result.exitCode).toBe(0)
  expect(result.output).toMatch(/Version \d+\.\d+/)
}, 60_000)
