import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  DEFAULT_SETTINGS,
  type GitOperation,
  type RpcRequest,
  ToolInputs,
  ToolOutputs,
} from '@rcm/protocol'

import { operationApprovalContext, operationHandler } from '../src/operations/dispatch'
import { execute } from '../src/operations/executors'
import { requiresApproval } from '../src/requests/approval-policy'

jest.setTimeout(60000)
let root: string
const ws = () => ({
  id: 'git-tools-test',
  name: 'Git tools test',
  root,
  enabled: true,
  policies: {
    fileRead: 'deny',
    fileWrite: 'deny',
    gitRead: 'allow',
    gitWrite: 'allow',
    command: 'deny',
  } as const,
})
const git = (...args: string[]) =>
  execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
const put = (file: string, content: string) => writeFile(path.join(root, file), content)
const settings = { ...DEFAULT_SETTINGS, gitReadTimeoutMs: 30000, gitCommitTimeoutMs: 30000 }
const request = (operation: GitOperation, payload: unknown): RpcRequest => ({
  kind: 'request',
  id: 'test',
  workspaceId: ws().id,
  version: 2,
  operation,
  payload,
  deadlineAt: Date.now() + 60000,
  settings,
})
async function call(operation: GitOperation, payload: unknown = {}) {
  const result = await execute(ws(), request(operation, payload))
  expect(ToolOutputs[operation].safeParse(result).success).toBe(true)
  return result
}
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'rcm-git-tools-')))
  git('init', '-b', 'main')
  git('config', 'user.name', 'Runtime Test')
  git('config', 'user.email', 'runtime-test@example.invalid')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'core.autocrlf', 'false')
  await mkdir(path.join(root, 'src'))
  await put('src/logo.png', 'logo')
  await put('README.md', 'ordinary needle\nsecond line\n')
  git('add', '.')
  git('commit', '-m', 'Baseline')
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

test('结构化文件清单、历史查询、逐行归属、文本搜索及引用解析', async () => {
  await put('.env', 'SECRET_CANARY needle')
  git('add', '-f', '.env')
  git('commit', '-m', 'Private fixture')
  await expect(call('git.ls_files', { patterns: ['*logo*', '*.png'] })).resolves.toMatchObject({
    files: ['src/logo.png'],
    complete: true,
  })
  const all = await call('git.ls_files')
  expect(all).toMatchObject({ complete: false, skippedCount: 1 })
  expect(JSON.stringify(all)).not.toContain('.env')
  await expect(call('git.ls_files', { limit: 1 })).resolves.toMatchObject({
    truncated: true,
    fileCount: 1,
  })
  await expect(call('git.rev_parse')).resolves.toMatchObject({ hash: git('rev-parse', 'HEAD') })
  const shown = await call('git.show')
  expect(shown).toMatchObject({ complete: false, skippedCount: 1 })
  expect(JSON.stringify(shown)).not.toContain('SECRET_CANARY')
  await expect(call('git.show', { ref: git('rev-parse', 'HEAD~1') })).resolves.toMatchObject({
    diff: expect.stringContaining('ordinary needle'),
  })
  await expect(call('git.blame', { path: 'README.md', limit: 1 })).resolves.toMatchObject({
    lines: [{ line: 1, text: 'ordinary needle', author: 'Runtime Test' }],
  })
  await expect(call('git.blame', { path: 'README.md' })).resolves.toMatchObject({
    lines: [{ line: 1 }, { line: 2 }],
  })
  await expect(call('git.blame', { path: 'README.md', startLine: 3 })).resolves.toMatchObject({
    lines: [],
  })
  const matches = await call('git.grep', { query: 'needle' })
  expect(matches).toMatchObject({
    matches: [{ path: 'README.md', line: 1, text: 'ordinary needle' }],
    skippedCount: 1,
  })
  expect(JSON.stringify(matches)).not.toContain('SECRET_CANARY')
  await expect(call('git.blame', { path: '.env' })).rejects.toThrow()
  expect(ToolInputs['git.show'].safeParse({ ref: 'HEAD:README.md' }).success).toBe(false)
  expect(ToolInputs['git.ls_files'].safeParse({ patterns: [':(exclude)*'] }).success).toBe(false)
})

test('分支及标签创建、列表、切换、删除；禁止删除当前分支和非快进删除', async () => {
  const hash = git('rev-parse', 'HEAD')
  await expect(call('git.branch_create', { name: 'feature/test' })).resolves.toMatchObject({
    name: 'feature/test',
    hash,
  })
  await expect(call('git.branch_list')).resolves.toMatchObject({
    branches: expect.arrayContaining([
      { name: 'main', hash, current: true },
      { name: 'feature/test', hash, current: false },
    ]),
  })
  await expect(call('git.tag_create', { name: 'v1.0.0' })).resolves.toMatchObject({
    name: 'v1.0.0',
    hash,
  })
  await expect(call('git.tag_list')).resolves.toMatchObject({ tags: [{ name: 'v1.0.0', hash }] })
  await expect(call('git.switch', { name: 'feature/test' })).resolves.toMatchObject({
    branch: 'feature/test',
    hash,
  })
  await expect(call('git.branch_delete', { name: 'feature/test' })).rejects.toThrow(
    'GIT_OPERATION_IN_PROGRESS',
  )
  await put('README.md', 'feature change\n')
  git('add', 'README.md')
  git('commit', '-m', 'Feature')
  await call('git.switch', { name: 'main' })
  await expect(call('git.branch_delete', { name: 'feature/test' })).rejects.toThrow(
    'GIT_NON_FAST_FORWARD',
  )
  await call('git.merge', { ref: 'feature/test' })
  await expect(call('git.branch_delete', { name: 'feature/test' })).resolves.toMatchObject({
    deleted: true,
  })
  await expect(call('git.tag_delete', { name: 'v1.0.0' })).resolves.toMatchObject({ deleted: true })
})

test('恢复、储藏、应用及删除使用普通路径与审批状态快照', async () => {
  await put('README.md', 'modified\n')
  git('add', 'README.md')
  await call('git.restore', { paths: ['README.md'] })
  expect(git('diff', '--cached')).toBe('')
  expect(await readFile(path.join(root, 'README.md'), 'utf8')).toBe('modified\n')
  const approval = await operationApprovalContext(
    ws(),
    'git.restore',
    { paths: ['README.md'], target: 'worktree' },
    settings,
  )
  await put('README.md', 'changed after approval\n')
  await expect(
    operationHandler('git.restore').execute(
      ws(),
      { paths: ['README.md'], target: 'worktree' },
      settings,
      { expectedFingerprint: approval.fingerprint },
    ),
  ).rejects.toThrow('GIT_STATE_CHANGED_DURING_APPROVAL')
  await call('git.restore', { paths: ['README.md'], target: 'worktree' })
  expect(await readFile(path.join(root, 'README.md'), 'utf8')).toContain('ordinary needle')
  await put('README.md', 'stash value\n')
  await call('git.stash_push', { message: 'runtime stash' })
  await expect(call('git.stash_list')).resolves.toMatchObject({
    stashes: [{ index: 0, subject: expect.stringContaining('runtime stash') }],
  })
  await call('git.stash_apply')
  expect(await readFile(path.join(root, 'README.md'), 'utf8')).toContain('stash value')
  await call('git.restore', { paths: ['README.md'], target: 'worktree' })
  await call('git.stash_pop')
  expect(await readFile(path.join(root, 'README.md'), 'utf8')).toContain('stash value')
  await call('git.stash_push')
  await call('git.stash_drop')
  await expect(call('git.stash_list')).resolves.toMatchObject({ stashes: [] })
})

test('cherry-pick 和 revert 对干净工作树执行单提交操作', async () => {
  git('switch', '-c', 'feature')
  await put('README.md', 'feature change\n')
  git('add', 'README.md')
  git('commit', '-m', 'Feature')
  const hash = git('rev-parse', 'HEAD')
  git('switch', 'main')
  await call('git.cherry_pick', { ref: hash })
  expect(await readFile(path.join(root, 'README.md'), 'utf8')).toContain('feature change')
  await call('git.revert', { ref: git('rev-parse', 'HEAD') })
  expect(await readFile(path.join(root, 'README.md'), 'utf8')).toContain('ordinary needle')
})

test('远程清单不泄露凭据；拒绝非 HTTPS 地址及敏感历史，网络操作不实际发起', async () => {
  git('remote', 'add', 'origin', 'https://user:CANARY@example.invalid/private/repo.git')
  const result = await call('git.remote_list')
  expect(result).toMatchObject({ remotes: [{ name: 'origin', url: 'https://example.invalid/…' }] })
  expect(JSON.stringify(result)).not.toContain('CANARY')
  await expect(
    operationApprovalContext(ws(), 'git.fetch', { branch: 'main' }, settings),
  ).rejects.toThrow('GIT_UNSUPPORTED_REMOTE')
  git('remote', 'set-url', 'origin', 'https://example.invalid/repo.git')
  await expect(
    operationApprovalContext(ws(), 'git.fetch', { branch: 'main' }, settings),
  ).resolves.toHaveProperty('fingerprint')
  await expect(
    operationApprovalContext(ws(), 'git.pull', { branch: 'main' }, settings),
  ).resolves.toHaveProperty('fingerprint')
  await expect(
    operationApprovalContext(ws(), 'git.push', { branch: 'main' }, settings),
  ).resolves.toHaveProperty('fingerprint')
  await put('.env', 'SECRET_CANARY')
  git('add', '-f', '.env')
  git('commit', '-m', 'Secret fixture')
  git('rm', '.env')
  git('commit', '-m', 'Remove secret fixture')
  await expect(
    operationApprovalContext(ws(), 'git.push', { branch: 'main' }, settings),
  ).rejects.toThrow()
})

test('拒绝脏工作树、不安全 Git 配置及 Git 权限禁用；修改工具审批独立于通用命令', async () => {
  await expect(requiresApproval(ws(), request('git.branch_create', { name: 'new' }))).resolves.toBe(
    false,
  )
  await expect(
    requiresApproval(ws(), request('git.restore', { paths: ['README.md'] })),
  ).resolves.toBe(true)
  await expect(
    execute(
      { ...ws(), policies: { ...ws().policies, gitRead: 'deny' } },
      request('git.ls_files', {}),
    ),
  ).rejects.toThrow('POLICY_DENIED')
  await expect(
    execute(
      { ...ws(), policies: { ...ws().policies, gitWrite: 'deny' } },
      request('git.branch_create', { name: 'new' }),
    ),
  ).rejects.toThrow('POLICY_DENIED')
  await call('git.branch_create', { name: 'feature' })
  await put('README.md', 'dirty')
  await expect(call('git.switch', { name: 'feature' })).rejects.toThrow('GIT_DIRTY_WORKTREE')
  git('config', 'filter.test.clean', 'unsafe')
  await expect(call('git.ls_files')).rejects.toMatchObject({
    message: 'GIT_FILTERS_NOT_ALLOWED',
    options: ['filter.*.clean'],
  })
})

test('统一 Git 调度保留原有查询审批文案、暂存快捷审批及提交指纹', async () => {
  expect(await operationApprovalContext(ws(), 'git.status', {}, settings)).toEqual({
    path: 'Git 工作区',
    preview: '读取 Git 工作区状态',
  })
  expect(await operationApprovalContext(ws(), 'git.log', { limit: 3 }, settings)).toMatchObject({
    preview: '读取最近 3 条提交记录',
  })
  expect(
    await operationApprovalContext(
      ws(),
      'git.diff',
      { mode: 'staged', paths: ['README.md'] },
      settings,
    ),
  ).toMatchObject({
    preview: '读取已暂存变更差异（1 个指定文件）',
  })
  await put('README.md', 'approval fixture\n')
  const add = await operationApprovalContext(ws(), 'git.add', { paths: ['README.md'] }, settings)
  expect(add).toMatchObject({
    quickApprovalText: 'git add -- README.md',
    fingerprint: expect.any(String),
  })
  await operationHandler('git.add').execute(ws(), { paths: ['README.md'] }, settings, {
    expectedFingerprint: add.fingerprint,
  })
  const commit = await operationApprovalContext(
    ws(),
    'git.commit',
    { message: 'approval fixture' },
    settings,
  )
  expect(commit).toMatchObject({
    fingerprint: expect.any(String),
    externalDetails: '暂存文件：README.md\n提交说明仅本机可见。',
  })
  await put('README.md', 'changed after commit approval\n')
  git('add', 'README.md')
  await expect(
    operationHandler('git.commit').execute(ws(), { message: 'approval fixture' }, settings, {
      expectedFingerprint: commit.fingerprint,
    }),
  ).rejects.toThrow('GIT_STATE_CHANGED_DURING_APPROVAL')
})

test('统一 Git 配置校验允许已隔离的 hooks 和普通配置，诊断不读取配置值', async () => {
  git('config', 'core.hooksPath', '.husky/_')
  git('config', 'core.fsmonitor', 'DO_NOT_EXECUTE')
  git('config', 'push.autoSetupRemote', 'true')
  git('config', 'color.ui', 'auto')
  await expect(call('git.status')).resolves.toEqual(expect.any(String))
  await expect(call('git.rev_parse')).resolves.toMatchObject({ hash: git('rev-parse', 'HEAD') })
  git('config', 'include.path', 'PRIVATE_CONFIG_CANARY')
  for (const op of ['git.status', 'git.rev_parse'] as const)
    await expect(call(op)).rejects.toMatchObject({
      message: 'GIT_UNSAFE_CONFIGURATION',
      options: ['include.path'],
    })
  const diagnosis = await call('git.config_list')
  expect(diagnosis).toMatchObject({
    entries: expect.arrayContaining([
      { key: 'include.path', status: 'blocked' },
      { key: 'core.hookspath', status: 'allowed' },
    ]),
    blockedCount: 1,
  })
  expect(JSON.stringify(diagnosis)).not.toContain('PRIVATE_CONFIG_CANARY')
  await expect(
    execute(
      { ...ws(), policies: { ...ws().policies, gitRead: 'deny' } },
      request('git.config_list', {}),
    ),
  ).rejects.toThrow('POLICY_DENIED')
})
