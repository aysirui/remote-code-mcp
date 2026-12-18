import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import { DEFAULT_SETTINGS } from '@rcm/protocol'

import { assertWorkspaceRoot } from '../../../workspace/filesystem/path-safety'
import type { LocalWorkspace } from '../../../workspace/state'

import { GitSafetyError, validateGitConfiguration } from './config-policy'
import { gitRemaining, withGitTimeout } from './timeout'

export const exec = promisify(execFile)
const nullDevice = process.platform === 'win32' ? 'NUL' : '/dev/null'

/**
 * 保留影响工具结果、工作区范围及自动执行的必要约束。
 * 不覆盖用户的身份、认证、SSH、代理、TLS、签名之外的普通开发配置。
 * hooks 可能执行工作区内被修改的脚本，因此 RCM 的专用 Git 工具不触发 hooks。
 */
export const gitArgs = [
  '--no-optional-locks',
  '--no-pager',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'diff.external=',
  '-c',
  'diff.trustExitCode=false',
  '-c',
  'diff.submodule=short',
  '-c',
  'core.hooksPath=' + nullDevice,
  '-c',
  'commit.gpgSign=false',
  '-c',
  'tag.gpgSign=false',
  '-c',
  'log.showSignature=false',
  '-c',
  'color.ui=false',
  '-c',
  'color.branch=false',
  '-c',
  'color.diff=false',
  '-c',
  'color.status=false',
  '-c',
  'submodule.recurse=false',
  '-c',
  'fetch.recurseSubmodules=false',
  '-c',
  'push.recurseSubmodules=no',
  '-c',
  'merge.autoStash=false',
  '-c',
  'rerere.enabled=false',
  '-c',
  'gc.auto=0',
  '-c',
  'maintenance.auto=false',
]

/**
 * 使用 Runtime 账号已有的开发环境，由 Git 处理 SSH、HTTPS 认证与用户配置。
 * 清除会改变实际仓库、索引、对象目录或注入额外 Git 参数的环境变量。
 * 允许标准网络传输，禁止 file、ext 及任意自定义 remote helper；不自行解析 SSH。
 */
export function gitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (
      /^GIT_/i.test(key) &&
      !/^GIT_(?:SSH(?:_COMMAND|_VARIANT)?|ASKPASS|CONFIG_GLOBAL|CONFIG_SYSTEM|CONFIG_NOSYSTEM|SSL_CAINFO|SSL_CAPATH)$/i.test(
        key,
      )
    )
      delete env[key]
  }
  return {
    ...env,
    GIT_ALLOW_PROTOCOL: 'https:ssh:http:git',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: 'cat',
    LC_ALL: 'C',
    GIT_TERMINAL_PROMPT: '0',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_NO_LAZY_FETCH: '1',
    GIT_EDITOR: 'false',
    GIT_SEQUENCE_EDITOR: 'false',
    GIT_MERGE_AUTOEDIT: 'no',
  }
}

const inside = (root: string, item: string) => item === root || item.startsWith(root + path.sep)

/** 检查授权根目录及独立仓库元数据，不加载仓库配置。 */
export async function assertGitMetadata(workspace: LocalWorkspace) {
  const root = await assertWorkspaceRoot(workspace)
  const metadata = path.join(root, '.git')
  const stat = await fs.lstat(metadata).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (!stat) {
    // 仅检查上级目录是否存在仓库标记，不加载或执行授权范围外的 Git 配置。
    let parent = path.dirname(root)
    while (parent !== root) {
      const marker = await fs
        .lstat(path.join(parent, '.git'))
        .catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined
          throw error
        })
      if (marker)
        throw new GitSafetyError(
          'GIT_REPOSITORY_OUTSIDE_WORKSPACE',
          'Git 仓库根目录不在授权工作区内',
          ['.git'],
        )
      const next = path.dirname(parent)
      if (next === parent) break
      parent = next
    }
    throw Error('GIT_OPERATION_FAILED')
  }
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new GitSafetyError('GIT_UNSAFE_REPOSITORY', '仅支持授权根目录内的独立 Git 仓库', ['.git'])
  for (const relative of [
    'commondir',
    'objects/info/alternates',
    'objects/info/http-alternates',
    'info/grafts',
    'refs/replace',
    'config.worktree',
  ]) {
    const item = await fs
      .lstat(path.join(metadata, relative))
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return undefined
        throw error
      })
    if (item)
      throw new GitSafetyError('GIT_UNSAFE_REPOSITORY', '仓库包含外置元数据或替换对象', [
        '.git/' + relative,
      ])
  }
  /** 检查相对 .git 的元数据项，缺失时返回空值，禁止通过链接访问其他文件。 */
  async function checkMetadataEntry(relative: string) {
    const item = await fs
      .lstat(path.join(metadata, relative))
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return undefined
        throw error
      })
    if (item?.isSymbolicLink() || (item?.isFile() && item.nlink > 1))
      throw new GitSafetyError('GIT_UNSAFE_REPOSITORY', '仓库元数据包含链接', [
        '.git/' + relative.replace(/^worktrees\/[^/]+/, 'worktrees/*'),
      ])
    return item
  }
  for (const relative of [
    'config',
    'HEAD',
    'objects',
    'objects/info',
    'objects/pack',
    'refs',
    'refs/heads',
    'refs/tags',
    'logs',
    'index',
    'packed-refs',
  ]) {
    await checkMetadataEntry(relative)
  }
  // 主仓库可登记其他工作树。只检查本地登记目录和关键文件，不跟随 gitdir 指向的外部路径。
  const worktrees = await checkMetadataEntry('worktrees')
  if (worktrees?.isDirectory()) {
    for (const name of await fs.readdir(path.join(metadata, 'worktrees'))) {
      const entry = 'worktrees/' + name
      if (!(await checkMetadataEntry(entry))?.isDirectory()) continue
      for (const file of ['HEAD', 'gitdir', 'commondir', 'index', 'config.worktree'])
        await checkMetadataEntry(entry + '/' + file)
    }
  }
  return root
}

/** 初始化 Git 仓库执行上下文，校验授权边界、元数据和配置，返回规范化根目录及配置快照。 */
export async function openGitRepository(
  workspace: LocalWorkspace,
  deadline = Date.now() + DEFAULT_SETTINGS.gitReadTimeoutMs,
) {
  const root = await assertGitMetadata(workspace)
  const bytes = await validateGitConfiguration(root, gitEnv(), deadline)
  // rev-parse 可同时输出工作树和 Git 元数据位置，无须启动两个子进程。
  const { stdout } = await withGitTimeout('rev-parse', () =>
    exec('git', [...gitArgs, 'rev-parse', '--show-toplevel', '--absolute-git-dir'], {
      cwd: root,
      env: gitEnv(),
      timeout: gitRemaining(deadline, 'rev-parse'),
      maxBuffer: 16 * 1024,
      windowsHide: true,
    }),
  )
  const [top, gitDir] = stdout.trimEnd().split(/\r?\n/)
  const repositoryRoot = await fs.realpath(top)
  const metadataRoot = await fs.realpath(gitDir)
  const normalize = (value: string) => (process.platform === 'win32' ? value.toLowerCase() : value)
  if (
    normalize(repositoryRoot) !== normalize(root) ||
    !inside(normalize(root), normalize(metadataRoot))
  )
    throw Error('GIT_REPOSITORY_OUTSIDE_WORKSPACE')
  if (!(await fs.readFile(path.join(root, '.git', 'config'))).equals(bytes))
    throw Error('GIT_STATE_CHANGED_DURING_APPROVAL')
  return { root, configBytes: bytes }
}

export async function assertWorkspaceGitRoot(workspace: LocalWorkspace, deadline?: number) {
  return (await openGitRepository(workspace, deadline)).root
}
