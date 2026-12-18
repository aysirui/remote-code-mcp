import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import type { RuntimeSettings } from '@rcm/protocol'

import type { LocalWorkspace } from '../../../workspace/state'

import { exec, gitArgs, gitEnv, openGitRepository } from './executor'
import { gitRemaining, GitTimeoutError } from './timeout'

/** 固定 Git 参数中的子命令，不将路径、URL 或提交说明写入诊断摘要。 */
function gitSubcommand(args: string[]) {
  let offset = 0
  while (args[offset] === '-c') offset += 2
  return (args[offset] === '--literal-pathspecs' ? args[offset + 1] : args[offset]) ?? 'git'
}

export const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
export const splitNul = (value: string) => value.split('\0').filter(Boolean)
export const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
export async function exists(filename: string) {
  try {
    return await fs.lstat(filename)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  }
}
/** Git 会话仅处理独立普通仓库，禁止外置元数据、替换对象及明确危险的仓库配置。 */
export async function openGitSession(
  workspace: LocalWorkspace,
  settings: RuntimeSettings,
  deadline = Date.now() + settings.gitReadTimeoutMs,
) {
  const { root, configBytes } = await openGitRepository(workspace, deadline)
  const metadata = path.join(root, '.git')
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
  remaining(step = 'preparation') {
    return gitRemaining(this.deadline, step)
  }
  /** 使用同一本机 Git 环境执行固定参数，保留超时、输出上限和配置复核。 */
  async run(args: string[], maxBuffer = 4 * 1024 * 1024, acceptExitOne = false) {
    // 会话建立后新增的独立工作树配置没有经过校验，不能让后续子命令加载。
    if (
      (await exists(path.join(this.metadata, 'config.worktree'))) ||
      digest(await fs.readFile(path.join(this.metadata, 'config'))) !== this.configHash
    )
      throw Error('GIT_STATE_CHANGED_DURING_APPROVAL')
    try {
      return (
        await exec('git', [...gitArgs, ...args], {
          cwd: this.root,
          env: gitEnv(),
          timeout: this.remaining(gitSubcommand(args)),
          maxBuffer,
          windowsHide: true,
        })
      ).stdout
    } catch (error) {
      const e = error as { code?: number | string; killed?: boolean; stdout?: string }
      if (acceptExitOne && e.code === 1) return e.stdout ?? ''
      if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
        throw Error('GIT_OUTPUT_LIMIT', { cause: error })
      if (e.killed) throw new GitTimeoutError(gitSubcommand(args), error)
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
    } catch (error) {
      if (error instanceof GitTimeoutError) throw error
      throw Error('GIT_INVALID_REF', { cause: error })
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
