import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import { resolveSafe } from '../../../workspace/path-safety'
import type { LocalWorkspace } from '../../../workspace/state'

export const exec = promisify(execFile)
const nullDevice = process.platform === 'win32' ? 'NUL' : '/dev/null'

/**
 * 固定 Git 配置：禁用外部 diff、fsmonitor、hooks 和签名。
 * 所有 Git 工具只调用内置子命令，不接受任意参数或 Shell。
 */
export const gitArgs = [
  '--no-optional-locks',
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
})

const inside = (root: string, item: string) => item === root || item.startsWith(root + path.sep)

/** Git 仓库必须恰好位于授权工作区根目录，且 .git 元数据不得指向工作区外。 */
export async function assertWorkspaceGitRoot(workspace: LocalWorkspace) {
  const root = await resolveSafe(workspace, '.')
  const [top, gitDir] = await Promise.all([
    exec('git', [...gitArgs, 'rev-parse', '--show-toplevel'], {
      cwd: root,
      env: gitEnv(),
      timeout: 5000,
      maxBuffer: 16 * 1024,
    }),
    exec('git', [...gitArgs, 'rev-parse', '--absolute-git-dir'], {
      cwd: root,
      env: gitEnv(),
      timeout: 5000,
      maxBuffer: 16 * 1024,
    }),
  ])
  const repositoryRoot = await fs.realpath(top.stdout.trim())
  const metadataRoot = await fs.realpath(gitDir.stdout.trim())
  const normalize = (value: string) => (process.platform === 'win32' ? value.toLowerCase() : value)
  if (normalize(repositoryRoot) !== normalize(root) || !inside(root, metadataRoot))
    throw Error('GIT_REPOSITORY_OUTSIDE_WORKSPACE')
  await assertNoGitFilters(root)
  return root
}

/** 所有 Git 入口拒绝有效配置中的外部 filter，包含 include 引入的配置。 */
export async function assertNoGitFilters(root: string) {
  try {
    const { stdout } = await exec(
      'git',
      [...gitArgs, 'config', '--includes', '--get-regexp', '^filter\\.'],
      {
        cwd: root,
        env: gitEnv(),
        timeout: 5000,
        maxBuffer: 32 * 1024,
      },
    )
    if (stdout.trim()) throw Error('GIT_FILTERS_NOT_ALLOWED')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'GIT_FILTERS_NOT_ALLOWED') throw error
    const code = (error as { code?: number | string }).code
    if (code !== 1) throw error
  }
}
