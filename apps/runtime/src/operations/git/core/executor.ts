import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import { resolveSafe } from '../../../workspace/filesystem/path-safety'
import type { LocalWorkspace } from '../../../workspace/state'

import { GitSafetyError, validateGitConfiguration } from './config-policy'

export const exec = promisify(execFile)
const nullDevice = process.platform === 'win32' ? 'NUL' : '/dev/null'

/**
 * 固定 Git 配置：禁用外部 diff、fsmonitor、hooks 和签名。
 * 所有 Git 工具只调用内置子命令，不接受任意参数或 Shell。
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
  'core.hooksPath=' + nullDevice,
  '-c',
  'commit.gpgSign=false',
  '-c',
  'log.showSignature=false',
  '-c',
  'diff.submodule=short',
  '-c',
  'core.attributesFile=' + nullDevice,
  '-c',
  'core.excludesFile=' + nullDevice,
  '-c',
  'core.untrackedCache=false',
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
  'tag.gpgSign=false',
  '-c',
  'gc.auto=0',
  '-c',
  'maintenance.auto=false',
  '-c',
  'protocol.allow=never',
  '-c',
  'protocol.https.allow=always',
  '-c',
  'http.followRedirects=false',
  '-c',
  'http.sslVerify=true',
  '-c',
  'credential.helper=',
]
export const gitEnv = () => ({
  PATH: process.env.PATH,
  Path: process.env.Path,
  SystemRoot: process.env.SystemRoot,
  TEMP: process.env.TEMP,
  TMP: process.env.TMP,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: nullDevice,
  GIT_OPTIONAL_LOCKS: '0',
  GIT_PAGER: 'cat',
  LC_ALL: 'C',
  GIT_TERMINAL_PROMPT: '0',
  GIT_ATTR_NOSYSTEM: '1',
  GIT_NO_REPLACE_OBJECTS: '1',
  GIT_NO_LAZY_FETCH: '1',
  GIT_EDITOR: 'false',
  GIT_SEQUENCE_EDITOR: 'false',
  GIT_MERGE_AUTOEDIT: 'no',
})

const inside = (root: string, item: string) => item === root || item.startsWith(root + path.sep)

/** 检查授权根目录及独立仓库元数据，不加载仓库配置。 */
export async function assertGitMetadata(workspace: LocalWorkspace) {
  const root = await resolveSafe(workspace, '.')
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
    'worktrees',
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
    const item = await fs
      .lstat(path.join(metadata, relative))
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return undefined
        throw error
      })
    if (item?.isSymbolicLink() || (item?.isFile() && item.nlink > 1))
      throw new GitSafetyError('GIT_UNSAFE_REPOSITORY', '仓库元数据包含链接', ['.git/' + relative])
  }
  return root
}

/** 初始化 Git 仓库执行上下文，校验授权边界、元数据和配置，返回规范化根目录及配置快照。 */
export async function openGitRepository(workspace: LocalWorkspace) {
  const root = await assertGitMetadata(workspace)
  const bytes = await validateGitConfiguration(root, gitEnv())
  // rev-parse 可同时输出工作树和 Git 元数据位置，无须启动两个子进程。
  const { stdout } = await exec(
    'git',
    [...gitArgs, 'rev-parse', '--show-toplevel', '--absolute-git-dir'],
    {
      cwd: root,
      env: gitEnv(),
      timeout: 5000,
      maxBuffer: 16 * 1024,
      windowsHide: true,
    },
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

export async function assertWorkspaceGitRoot(workspace: LocalWorkspace) {
  return (await openGitRepository(workspace)).root
}
