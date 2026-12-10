import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import type { RuntimeSettings } from '@rcm/protocol'

import { resolveSafe } from '../../../workspace/path-safety'
import type { LocalWorkspace } from '../../../workspace/state'

import { assertWorkspaceGitRoot, exec, gitArgs, gitEnv } from './executor'

export const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
export const splitNul = (value: string) => value.split('\0').filter(Boolean)
export const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const nullDevice = process.platform === 'win32' ? 'NUL' : '/dev/null'
const fixedArgs = [
  ...gitArgs,
  '--no-pager',
  '-c',
  'core.attributesFile=' + nullDevice,
  '-c',
  'core.excludesFile=' + nullDevice,
  '-c',
  'core.untrackedCache=false',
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
const environment = () => ({
  ...gitEnv(),
  GIT_NO_REPLACE_OBJECTS: '1',
  GIT_NO_LAZY_FETCH: '1',
  GIT_EDITOR: 'false',
  GIT_SEQUENCE_EDITOR: 'false',
  GIT_MERGE_AUTOEDIT: 'no',
})
export async function exists(filename: string) {
  try {
    return await fs.lstat(filename)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  }
}
function safeConfigKey(key: string) {
  return /^(?:core\.(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|symlinks|autocrlf|longpaths|safecrlf|precomposeunicode|quotepath|editor|eol)|user\.(?:name|email)|remote\.[\w.-]+\.(?:url|fetch|pushurl)|branch\..+\.(?:remote|merge|description|vscode-merge-base)|extensions\.objectformat|(?:commit|tag)\.gpgsign|pull\.(?:rebase|ff)|push\.default|init\.defaultbranch|gui\.wmstate)$/i.test(
    key,
  )
}

/** 新工具仅处理独立普通仓库，禁止外置元数据、替换对象及未经审查的本地配置。 */
export async function openGitSession(
  workspace: LocalWorkspace,
  settings: RuntimeSettings,
  deadline = Date.now() + settings.gitReadTimeoutMs,
) {
  const root = await resolveSafe(workspace, '.')
  const metadata = path.join(root, '.git')
  const stat = await exists(metadata)
  if (!stat?.isDirectory() || stat.isSymbolicLink()) throw Error('GIT_UNSAFE_REPOSITORY')
  for (const relative of [
    'commondir',
    'objects/info/alternates',
    'objects/info/http-alternates',
    'info/grafts',
    'refs/replace',
    'config.worktree',
    'worktrees',
  ]) {
    if (await exists(path.join(metadata, relative))) throw Error('GIT_UNSAFE_REPOSITORY')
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
    const item = await exists(path.join(metadata, relative))
    if (item?.isSymbolicLink() || (item?.isFile() && item.nlink > 1))
      throw Error('GIT_UNSAFE_REPOSITORY')
  }
  const configPath = path.join(metadata, 'config')
  if (!(await exists(configPath))?.isFile()) throw Error('GIT_UNSAFE_REPOSITORY')
  const configBytes = await fs.readFile(configPath)
  if (configBytes.length > 128 * 1024) throw Error('GIT_UNSAFE_CONFIGURATION')
  const configKeys = await exec(
    'git',
    ['config', '--file', configPath, '--no-includes', '--name-only', '-z', '--list'],
    {
      cwd: root,
      env: environment(),
      timeout: 5000,
      maxBuffer: 128 * 1024,
    },
  )
  if (splitNul(configKeys.stdout).some((key) => !safeConfigKey(key)))
    throw Error('GIT_UNSAFE_CONFIGURATION')
  await assertWorkspaceGitRoot(workspace)
  if (digest(await fs.readFile(configPath)) !== digest(configBytes))
    throw Error('GIT_STATE_CHANGED_DURING_APPROVAL')
  return new GitSession(workspace, root, metadata, settings, deadline, digest(configBytes))
}

export class GitSession {
  constructor(
    readonly workspace: LocalWorkspace,
    readonly root: string,
    readonly metadata: string,
    readonly settings: RuntimeSettings,
    readonly deadline: number,
    readonly configHash: string,
  ) {}
  remaining() {
    const ms = this.deadline - Date.now()
    if (ms <= 0) throw Error('GIT_READ_TIMEOUT')
    return ms
  }
  async run(args: string[], maxBuffer = 4 * 1024 * 1024, acceptExitOne = false) {
    if (digest(await fs.readFile(path.join(this.metadata, 'config'))) !== this.configHash)
      throw Error('GIT_STATE_CHANGED_DURING_APPROVAL')
    try {
      return (
        await exec('git', [...fixedArgs, ...args], {
          cwd: this.root,
          env: environment(),
          timeout: this.remaining(),
          maxBuffer,
          windowsHide: true,
        })
      ).stdout
    } catch (error) {
      const e = error as { code?: number | string; killed?: boolean; stdout?: string }
      if (acceptExitOne && e.code === 1) return e.stdout ?? ''
      if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
        throw Error('GIT_OUTPUT_LIMIT', { cause: error })
      if (e.killed) throw Error('GIT_READ_TIMEOUT', { cause: error })
      throw error
    }
  }
  async ref(ref: string) {
    const value = (
      await this.run(
        ['rev-parse', '--verify', '--quiet', '--end-of-options', ref + '^{commit}'],
        1024,
        true,
      )
    ).trim()
    if (!objectId.test(value)) throw Error('GIT_REF_NOT_FOUND')
    return value
  }
  async exactRef(ref: string) {
    const value = (
      await this.run(['rev-parse', '--verify', '--quiet', '--end-of-options', ref], 1024, true)
    ).trim()
    if (value && !objectId.test(value)) throw Error('GIT_INVALID_REF')
    return value
  }
  async currentBranch() {
    return (await this.run(['symbolic-ref', '--quiet', '--short', 'HEAD'], 1024, true)).trim()
  }
  async checkName(ref: string) {
    try {
      await this.run(['check-ref-format', ref], 1024)
    } catch {
      throw Error('GIT_INVALID_REF')
    }
  }
  async tree(hash: string) {
    if (!objectId.test(hash)) throw Error('GIT_INVALID_REF')
    const entries = splitNul(await this.run(['ls-tree', '-r', '-z', hash]))
    return entries.map((entry) => {
      const match = /^(\d+) (\w+) ([a-f0-9]+)\t([\s\S]+)$/.exec(entry)
      if (!match || !objectId.test(match[3])) throw Error('GIT_UNSAFE_TREE')
      return { mode: match[1], type: match[2], hash: match[3], path: match[4] }
    })
  }
  async assertIdle() {
    for (const name of [
      'MERGE_HEAD',
      'CHERRY_PICK_HEAD',
      'REVERT_HEAD',
      'rebase-merge',
      'rebase-apply',
      'sequencer',
      'index.lock',
      'BISECT_START',
    ]) {
      if (await exists(path.join(this.metadata, name))) throw Error('GIT_OPERATION_IN_PROGRESS')
    }
  }
}
