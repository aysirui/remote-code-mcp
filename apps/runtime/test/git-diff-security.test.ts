import { execFileSync } from 'node:child_process'
import { link, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { DEFAULT_SETTINGS } from '@rcm/protocol'

import { gitCommit } from '../src/operations/git/tools/history/commit'
import { gitAdd } from '../src/operations/git/tools/staging/add'
import { gitDiff } from '../src/operations/git/tools/worktree/diff'
import { gitStatus } from '../src/operations/git/tools/worktree/status'
import { isSensitive } from '../src/workspace/filesystem/access-policy'
import { readFileBytes } from '../src/workspace/filesystem/io'

let workspaceRoot: string
const workspace = () => ({
  id: 'git-diff-security-test',
  name: 'Git Diff security test',
  root: workspaceRoot,
  enabled: true,
  policies: {
    fileRead: 'allow',
    fileWrite: 'allow',
    gitRead: 'allow',
    gitWrite: 'allow',
    command: 'deny',
  } as const,
})

beforeEach(async () => {
  // 模拟 Runtime 授权时保存的规范化路径，避免临时目录别名触发根目录变更拦截。
  workspaceRoot = await realpath(await mkdtemp(path.join(os.tmpdir(), 'rcm-git-diff-')))
  execFileSync('git', ['init'], { cwd: workspaceRoot })
  execFileSync('git', ['config', 'user.name', 'Runtime Test'], { cwd: workspaceRoot })
  execFileSync('git', ['config', 'user.email', 'runtime-test@example.invalid'], {
    cwd: workspaceRoot,
  })
})

afterEach(async () => {
  // Windows 的 Git 子进程在输出超限被终止后可能短暂占用测试目录。
  // 使用 Node 原生有限重试，仅清理测试夹具；持续占用仍视为测试失败。
  await rm(workspaceRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test('shared sensitive-name rules recognize secret file extensions regardless of case', () => {
  expect(isSensitive('client.PEM')).toBe(true)
  expect(isSensitive('identity.P12')).toBe(true)
  expect(isSensitive('private.key')).toBe(true)
  expect(isSensitive('README.md')).toBe(false)
})

test('Git diff excludes sensitive directories, filenames and extensions', async () => {
  await mkdir(path.join(workspaceRoot, '.aws'), { recursive: true })
  await mkdir(path.join(workspaceRoot, '.kube'), { recursive: true })
  await mkdir(path.join(workspaceRoot, 'secrets'), { recursive: true })
  await mkdir(path.join(workspaceRoot, 'certs'), { recursive: true })
  await writeFile(path.join(workspaceRoot, '.aws', 'credentials'), 'AWS_SECRET_BASELINE')
  await writeFile(path.join(workspaceRoot, '.kube', 'config'), 'KUBE_SECRET_BASELINE')
  await writeFile(path.join(workspaceRoot, 'secrets', 'token.json'), 'APP_SECRET_BASELINE')
  await writeFile(path.join(workspaceRoot, 'certs', 'client.crt'), 'CERT_SECRET_BASELINE')
  await writeFile(path.join(workspaceRoot, '.npmrc'), 'NPM_TOKEN_BASELINE')
  await writeFile(path.join(workspaceRoot, 'id_rsa'), 'SSH_PRIVATE_KEY_BASELINE')
  await writeFile(path.join(workspaceRoot, 'private.PEM'), 'PEM_PRIVATE_KEY_BASELINE')
  await writeFile(path.join(workspaceRoot, 'README.md'), 'ordinary baseline')

  execFileSync(
    'git',
    [
      'add',
      '-f',
      '--',
      '.aws',
      '.kube',
      'secrets',
      'certs',
      '.npmrc',
      'id_rsa',
      'private.PEM',
      'README.md',
    ],
    { cwd: workspaceRoot },
  )
  execFileSync('git', ['commit', '-m', 'Create baseline'], { cwd: workspaceRoot })

  await writeFile(path.join(workspaceRoot, '.aws', 'credentials'), 'AWS_SECRET_CHANGED')
  await writeFile(path.join(workspaceRoot, '.kube', 'config'), 'KUBE_SECRET_CHANGED')
  await writeFile(path.join(workspaceRoot, 'secrets', 'token.json'), 'APP_SECRET_CHANGED')
  await writeFile(path.join(workspaceRoot, 'certs', 'client.crt'), 'CERT_SECRET_CHANGED')
  await writeFile(path.join(workspaceRoot, '.npmrc'), 'NPM_TOKEN_CHANGED')
  await writeFile(path.join(workspaceRoot, 'id_rsa'), 'SSH_PRIVATE_KEY_CHANGED')
  await writeFile(path.join(workspaceRoot, 'private.PEM'), 'PEM_PRIVATE_KEY_CHANGED')
  await writeFile(path.join(workspaceRoot, 'README.md'), 'ordinary changed')

  const { diff } = await gitDiff(workspace())
  expect(diff).toContain('ordinary changed')
  for (const secret of [
    'AWS_SECRET_CHANGED',
    'KUBE_SECRET_CHANGED',
    'APP_SECRET_CHANGED',
    'CERT_SECRET_CHANGED',
    'NPM_TOKEN_CHANGED',
    'SSH_PRIVATE_KEY_CHANGED',
    'PEM_PRIVATE_KEY_CHANGED',
  ]) {
    expect(diff).not.toContain(secret)
  }
})

test('Git 支持公开环境模板且不展示真实环境文件 Diff', async () => {
  const templates = ['.env.example', '.env.docker.example', '.ENV.PRODUCTION.EXAMPLE']
  const secrets = ['.env', '.env.local', '.ENV.PRODUCTION']
  for (const file of [...templates, ...secrets])
    await writeFile(path.join(workspaceRoot, file), 'BASELINE')
  execFileSync('git', ['add', '-f', '--', ...templates, ...secrets], { cwd: workspaceRoot })
  execFileSync('git', ['commit', '-m', 'Baseline'], { cwd: workspaceRoot })
  for (const file of templates)
    await writeFile(path.join(workspaceRoot, file), 'PUBLIC_TEMPLATE_CHANGED')
  for (const file of secrets)
    await writeFile(path.join(workspaceRoot, file), 'SECRET_VALUE_CHANGED')
  const { diff } = await gitDiff(workspace())
  expect(diff).toContain('PUBLIC_TEMPLATE_CHANGED')
  expect(diff).not.toContain('SECRET_VALUE_CHANGED')
  const status = await gitStatus(workspace())
  for (const file of templates) expect(status).toContain(file)
  expect(status).not.toContain('.env.local')
  const writable = workspace()
  await expect(gitAdd(writable, templates)).resolves.toMatchObject({
    staged: expect.arrayContaining(templates),
  })
  await expect(gitCommit(writable, 'Update public templates')).resolves.toMatchObject({
    committed: expect.arrayContaining(templates),
  })
  await expect(gitAdd(writable, ['.env.local'])).rejects.toThrow('SENSITIVE_PATH_DENIED')
})

test('pnpm 注入的工作区内硬链接可以读取并获取差异', async () => {
  await mkdir(path.join(workspaceRoot, 'packages/protocol'), { recursive: true })
  const source = path.join(workspaceRoot, 'packages/protocol/package.json')
  await writeFile(source, '{"name":"@example/protocol"}')
  execFileSync('git', ['add', '.'], { cwd: workspaceRoot })
  execFileSync('git', ['commit', '-m', 'Baseline'], { cwd: workspaceRoot })
  const dependency = path.join(
    workspaceRoot,
    'node_modules/.pnpm/protocol/node_modules/@example/protocol',
  )
  await mkdir(dependency, { recursive: true })
  await link(source, path.join(dependency, 'package.json'))
  await writeFile(source, '{"name":"@example/protocol","version":"1.0.1"}')
  expect(
    (await readFileBytes(workspace(), 'packages/protocol/package.json', 4096)).toString(),
  ).toContain('1.0.1')
  const result = await gitDiff(workspace())
  expect(result).toMatchObject({ complete: true, fileCount: 1, skippedFileCount: 0 })
  expect(result.diff).toContain('1.0.1')
  expect(
    (
      await readFileBytes(
        workspace(),
        'node_modules/.pnpm/protocol/node_modules/@example/protocol/package.json',
        4096,
      )
    ).toString(),
  ).toContain('1.0.1')
})

test('Git 已跟踪的普通依赖文件允许查看差异和暂存，敏感文件仍拒绝', async () => {
  await mkdir(path.join(workspaceRoot, 'node_modules/demo'), { recursive: true })
  const file = 'node_modules/demo/index.js'
  const sensitive = 'node_modules/demo/.env'
  await writeFile(path.join(workspaceRoot, file), 'baseline')
  await writeFile(path.join(workspaceRoot, sensitive), 'SECRET_BASELINE')
  execFileSync('git', ['add', '-f', '--', file, sensitive], { cwd: workspaceRoot })
  execFileSync('git', ['commit', '-m', 'Baseline'], { cwd: workspaceRoot })
  await writeFile(path.join(workspaceRoot, file), 'dependency changed')
  await writeFile(path.join(workspaceRoot, sensitive), 'SECRET_CHANGED')
  const result = await gitDiff(workspace())
  expect(result.diff).toContain('dependency changed')
  expect(result.diff).not.toContain('SECRET_CHANGED')
  await expect(gitAdd(workspace(), [file])).resolves.toMatchObject({ staged: [file] })
  await expect(gitAdd(workspace(), [sensitive])).rejects.toThrow('SENSITIVE_PATH_DENIED')
})

test('首次提交前分别读取已暂存、未暂存及全部差异，支持指定路径', async () => {
  await writeFile(path.join(workspaceRoot, 'one.txt'), 'STAGED')
  await writeFile(path.join(workspaceRoot, 'two.txt'), 'SECOND')
  execFileSync('git', ['add', '.'], { cwd: workspaceRoot })
  await writeFile(path.join(workspaceRoot, 'one.txt'), 'WORKTREE')
  const staged = await gitDiff(workspace(), DEFAULT_SETTINGS, { mode: 'staged' })
  expect(staged.diff).toContain('STAGED')
  expect(staged.diff).not.toContain('WORKTREE')
  const unstaged = await gitDiff(workspace())
  expect(unstaged.diff).toContain('WORKTREE')
  expect(unstaged.diff).not.toContain('SECOND')
  const all = await gitDiff(workspace(), DEFAULT_SETTINGS, { mode: 'all', paths: ['one.txt'] })
  expect(all.diff).toContain('WORKTREE')
  expect(all.diff).not.toContain('STAGED')
  expect(all.diff).not.toContain('SECOND')
})

test('文件数上限只统计实际差异，删除整个目录仍返回删除补丁', async () => {
  await mkdir(path.join(workspaceRoot, 'old/nested'), { recursive: true })
  await writeFile(path.join(workspaceRoot, 'old/nested/removed.txt'), 'DELETE_ME')
  await writeFile(path.join(workspaceRoot, 'unchanged.txt'), 'UNCHANGED')
  execFileSync('git', ['add', '.'], { cwd: workspaceRoot })
  execFileSync('git', ['commit', '-m', 'Baseline'], { cwd: workspaceRoot })
  await rm(path.join(workspaceRoot, 'old'), { recursive: true })
  const result = await gitDiff(workspace(), { ...DEFAULT_SETTINGS, gitDiffMaxFiles: 1 })
  expect(result).toMatchObject({ complete: true, fileCount: 1 })
  expect(result.diff).toContain('-DELETE_ME')
})

test('已暂存文件与目录替换不通过路径前缀泄露敏感后代', async () => {
  await writeFile(path.join(workspaceRoot, 'foo'), 'old file')
  execFileSync('git', ['add', '.'], { cwd: workspaceRoot })
  execFileSync('git', ['commit', '-m', 'Baseline'], { cwd: workspaceRoot })
  await rm(path.join(workspaceRoot, 'foo'))
  await mkdir(path.join(workspaceRoot, 'foo'))
  await writeFile(path.join(workspaceRoot, 'foo/.env'), 'SECRET_CANARY')
  await writeFile(path.join(workspaceRoot, 'foo/allowed.txt'), 'PUBLIC_CONTENT')
  execFileSync('git', ['add', '-A'], { cwd: workspaceRoot })
  const result = await gitDiff(workspace(), DEFAULT_SETTINGS, { mode: 'staged' })
  expect(result.diff).toContain('-old file')
  expect(result.diff).toContain('PUBLIC_CONTENT')
  expect(result.diff).not.toContain('SECRET_CANARY')
  expect(result).toMatchObject({ complete: false, skippedFileCount: 1 })
  expect(result.warnings).toContainEqual({ code: 'SENSITIVE_PATH_DENIED' })
})

test('超大补丁明确返回截断状态，不返回半截补丁', async () => {
  await writeFile(path.join(workspaceRoot, 'large.txt'), 'base')
  execFileSync('git', ['add', '.'], { cwd: workspaceRoot })
  execFileSync('git', ['commit', '-m', 'Baseline'], { cwd: workspaceRoot })
  await writeFile(path.join(workspaceRoot, 'large.txt'), 'large content\n'.repeat(1000))
  const result = await gitDiff(workspace(), { ...DEFAULT_SETTINGS, gitDiffLimitBytes: 100 })
  expect(result).toMatchObject({ complete: false, truncated: true, diff: '' })
  expect(result.warnings).toContainEqual({ code: 'GIT_DIFF_OUTPUT_LIMIT' })
})
