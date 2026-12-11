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
import * as gitExecutor from '../src/operations/git/core/executor'
import { GitSession, openGitSession } from '../src/operations/git/core/session'
import { displayRemoteAddress } from '../src/operations/git/tools/remote/target'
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

test('远程清单和审批不泄露 URL 凭据；已有历史由用户审批确认而不是扫描拦截', async () => {
  git('remote', 'add', 'origin', 'https://user:CANARY@example.invalid/private/repo.git')
  expect(await call('git.remote_list')).toMatchObject({
    remotes: [{ name: 'origin', url: 'https://example.invalid/…' }],
  })
  const approval = await operationApprovalContext(ws(), 'git.fetch', { branch: 'main' }, settings)
  expect(approval.preview).toContain('https://example.invalid/private/repo.git')
  expect(JSON.stringify(approval)).not.toContain('CANARY')
  await put('.env', 'SECRET_CANARY')
  git('add', '-f', '.env')
  git('commit', '-m', 'Secret fixture')
  git('rm', '.env')
  git('commit', '-m', 'Remove secret fixture')
  const push = await operationApprovalContext(ws(), 'git.push', { branch: 'main' }, settings)
  expect(push.preview).toContain('完整历史')
  expect(push.preview).toContain(git('rev-parse', 'HEAD'))
  expect(JSON.stringify(push)).not.toContain('SECRET_CANARY')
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
  git('config', 'custom.developerSetting', 'ordinary')
  git('config', 'http.proxy', 'http://127.0.0.1:12345')
  git('config', 'filter.example.required', 'false')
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
      { key: 'custom.developersetting', status: 'allowed' },
      { key: 'http.proxy', status: 'allowed' },
      { key: 'filter.*.required', status: 'allowed' },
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

test.each([
  ['git@example.invalid:owner/project.git', 'ssh://example.invalid/…'],
  ['ssh://git@example.invalid:2222/owner/project.git', 'ssh://example.invalid:2222/…'],
  ['git@[::1]:owner/project.git', 'ssh://[::1]/…'],
  ['ssh://git@[::1]:2222/owner/project.git', 'ssh://[::1]:2222/…'],
  ['example.invalid:owner/project.git', 'ssh://example.invalid/…'],
  ['https://user:secret@example.invalid/repo?token=secret', 'https://example.invalid/…'],
  ['file:///tmp/repo', '本地或自定义远程（地址已隐藏）'],
  ['ext::ssh example.invalid', '本地或自定义远程（地址已隐藏）'],
])('远程地址仅展示脱敏信息 %s', (url, display) => {
  expect(displayRemoteAddress(url)).toBe(display)
})

test('SSH 远程清单脱敏、fetch/pull/push 审批及 pushurl 变更复核', async () => {
  git('remote', 'add', 'origin', 'git@example.invalid:private/project.git')
  expect(await call('git.remote_list')).toMatchObject({
    remotes: [{ name: 'origin', url: 'ssh://example.invalid/…' }],
  })
  for (const op of ['git.fetch', 'git.pull', 'git.push'] as const) {
    expect(await requiresApproval(ws(), request(op, { branch: 'main' }))).toBe(true)
    expect(await operationApprovalContext(ws(), op, { branch: 'main' }, settings)).toMatchObject({
      fingerprint: expect.any(String),
      preview: expect.stringContaining('ssh://example.invalid/private/project.git'),
    })
  }
  git(
    'remote',
    'set-url',
    '--push',
    'origin',
    'ssh://git@push.example.invalid:2222/owner/project.git',
  )
  const approval = await operationApprovalContext(ws(), 'git.push', { branch: 'main' }, settings)
  expect(approval.preview).toContain('ssh://push.example.invalid:2222/owner/project.git')
  git('remote', 'set-url', '--push', 'origin', 'git@other.example.invalid:owner/project.git')
  await expect(
    operationHandler('git.push').execute(ws(), { branch: 'main' }, settings, {
      expectedFingerprint: approval.fingerprint,
    }),
  ).rejects.toThrow('GIT_STATE_CHANGED_DURING_APPROVAL')
  git('config', '--add', 'remote.origin.pushurl', 'git@example.invalid:other.git')
  await expect(
    operationApprovalContext(ws(), 'git.push', { branch: 'main' }, settings),
  ).rejects.toThrow('GIT_UNSUPPORTED_REMOTE')
  git('config', 'core.sshCommand', 'DO_NOT_EXECUTE')
  await expect(call('git.status')).rejects.toMatchObject({
    message: 'GIT_UNSAFE_CONFIGURATION',
    options: ['core.sshcommand'],
  })
})

test('远程同步使用原生远程名称、明确 refspec，不单独处理 SSH', async () => {
  git('remote', 'add', 'origin', 'git@example.invalid:owner/project.git')
  const hash = git('rev-parse', 'HEAD')
  const original = GitSession.prototype.run
  const calls: string[][] = []
  const run = jest.spyOn(GitSession.prototype, 'run').mockImplementation(async function (
    this: GitSession,
    args,
    maxBuffer,
    acceptExitOne,
  ) {
    if (args[0] === 'fetch' || args[2] === 'push') {
      calls.push(args)
      if (args[0] === 'fetch') git('update-ref', 'refs/remotes/origin/main', hash)
      return ''
    }
    return original.call(this, args, maxBuffer, acceptExitOne)
  })
  try {
    await expect(call('git.push', { branch: 'main' })).resolves.toMatchObject({ hash })
    await expect(call('git.fetch', { branch: 'main' })).resolves.toMatchObject({ hash })
    await expect(call('git.pull', { branch: 'main' })).resolves.toMatchObject({ hash })
    const fetch = [
      'fetch',
      '--no-tags',
      '--no-prune',
      '--no-prune-tags',
      '--refmap=',
      '--no-recurse-submodules',
      '--no-write-fetch-head',
      '--no-auto-maintenance',
      'origin',
      'refs/heads/main:refs/remotes/origin/main',
    ]
    expect(calls).toEqual([
      [
        '-c',
        'remote.origin.mirror=false',
        'push',
        '--porcelain',
        '--no-verify',
        '--no-follow-tags',
        '--recurse-submodules=no',
        'origin',
        hash + ':refs/heads/main',
      ],
      fetch,
      fetch,
    ])
  } finally {
    run.mockRestore()
  }
})

test('使用用户 Git 配置及原生 URL 重写规则，审批后目的地变化则拒绝', async () => {
  const old = process.env.GIT_CONFIG_GLOBAL
  const folder = await mkdtemp(path.join(os.tmpdir(), 'rcm-git-global-'))
  const config = path.join(folder, 'config')
  try {
    process.env.GIT_CONFIG_GLOBAL = config
    await writeFile(config, '[url "ssh://git@first.example.invalid/"]\n insteadOf = alias:\n')
    git('remote', 'add', 'origin', 'alias:owner/project.git')
    const approval = await operationApprovalContext(ws(), 'git.push', { branch: 'main' }, settings)
    expect(approval.preview).toContain('ssh://first.example.invalid/owner/project.git')
    await writeFile(config, '[url "ssh://git@second.example.invalid/"]\n insteadOf = alias:\n')
    await expect(
      operationHandler('git.push').execute(ws(), { branch: 'main' }, settings, {
        expectedFingerprint: approval.fingerprint,
      }),
    ).rejects.toThrow('GIT_STATE_CHANGED_DURING_APPROVAL')
  } finally {
    if (old === undefined) delete process.env.GIT_CONFIG_GLOBAL
    else process.env.GIT_CONFIG_GLOBAL = old
    await rm(folder, { recursive: true, force: true })
  }
})

test('原生 Git 使用本机 SSH、凭据环境，但不继承仓库重定向及协议覆盖变量', async () => {
  const old = process.env
  process.env = {
    ...old,
    SSH_AUTH_SOCK: 'test-agent',
    GIT_SSH_COMMAND: 'ssh -F user-config',
    GIT_CONFIG_GLOBAL: 'user-config',
    GIT_DIR: 'outside',
    GIT_WORK_TREE: 'outside',
    GIT_CONFIG_COUNT: '1',
    GIT_ALLOW_PROTOCOL: 'ext:file',
  }
  try {
    const env = gitExecutor.gitEnv()
    expect(env).toMatchObject({
      SSH_AUTH_SOCK: 'test-agent',
      GIT_SSH_COMMAND: 'ssh -F user-config',
      GIT_CONFIG_GLOBAL: 'user-config',
      GIT_ALLOW_PROTOCOL: 'https:ssh:http:git',
      GIT_TERMINAL_PROMPT: '0',
    })
    expect(env.GIT_DIR).toBeUndefined()
    expect(env.GIT_WORK_TREE).toBeUndefined()
    expect(env.GIT_CONFIG_COUNT).toBeUndefined()
  } finally {
    process.env = old
  }
})

test('本地文件和外部 helper 由 Git 自身协议限制拒绝，不需要自研地址校验', async () => {
  const session = await openGitSession(ws(), settings)
  for (const url of ['file:///tmp/remote.git', 'ext::echo NEVER_EXECUTE']) {
    git('remote', 'add', 'origin', url)
    const current = await openGitSession(ws(), settings)
    await expect(current.run(['fetch', '--no-tags', 'origin', 'refs/heads/main'])).rejects.toThrow(
      /transport .* not allowed/,
    )
    git('remote', 'remove', 'origin')
  }
  expect(session.root).toBe(root)
})

test('Git 暂存支持同时新增、修改及删除跟踪文件（包括已删除的父目录）', async () => {
  await mkdir(path.join(root, 'obsolete'))
  await put('obsolete/old.txt', 'old')
  git('add', '--', 'obsolete/old.txt')
  git('commit', '-m', 'Track obsolete file')
  await rm(path.join(root, 'obsolete'), { recursive: true })
  await put('README.md', 'updated')
  await put('new.txt', 'new')
  const paths = ['README.md', 'new.txt', 'obsolete/old.txt']
  const approval = await operationApprovalContext(ws(), 'git.add', { paths }, settings)
  expect(approval.preview).toContain('obsolete/old.txt（删除）')
  await expect(call('git.add', { paths })).resolves.toMatchObject({
    staged: expect.arrayContaining(paths),
  })
  const changes = git('diff', '--cached', '--name-status')
  expect(changes).toContain('M\tREADME.md')
  expect(changes).toContain('A\tnew.txt')
  expect(changes).toContain('D\tobsolete/old.txt')
  await expect(call('git.add', { paths: ['never-existed.txt'] })).rejects.toThrow('FILE_NOT_FOUND')
})

test('已删除文件审批指纹在文件恢复后失效，并拒绝将整个缺失目录当作单文件暂存', async () => {
  await mkdir(path.join(root, 'obsolete'))
  await put('obsolete/old.txt', 'original')
  git('add', '--', 'obsolete/old.txt')
  git('commit', '-m', 'Track obsolete file')
  await rm(path.join(root, 'obsolete'), { recursive: true })
  await expect(call('git.add', { paths: ['obsolete'] })).rejects.toThrow('FILE_NOT_FOUND')
  const payload = { paths: ['obsolete/old.txt'] }
  const approval = await operationApprovalContext(ws(), 'git.add', payload, settings)
  await mkdir(path.join(root, 'obsolete'))
  await put('obsolete/old.txt', 'restored')
  await expect(
    operationHandler('git.add').execute(ws(), payload, settings, {
      expectedFingerprint: approval.fingerprint,
    }),
  ).rejects.toThrow('GIT_STATE_CHANGED_DURING_APPROVAL')
  expect(git('diff', '--cached', '--name-only')).toBe('')
})
