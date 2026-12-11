import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import { DEFAULT_SETTINGS, type RuntimeSettings, ToolInputs } from '@rcm/protocol'

import {
  assertSafeRelativePath,
  isSensitive,
  resolveSafe,
} from '../../../../workspace/filesystem/path-safety'
import type { LocalWorkspace } from '../../../../workspace/state'
import type { OperationHandler } from '../../../operation'
import { assertWorkspaceGitRoot, exec, gitArgs, gitEnv } from '../../core/executor'

/**
 * 按实际差异读取 Git 补丁。索引枚举不读取工作树正文；先隔离危险路径，
 * 再让 Git 在通过检查的字面路径内发现差异，避免未验证的硬链接被 Git 读取。
 * 文件数限制只统计实际差异；安全筛选和输出截断均显式返回。
 */
export async function gitDiff(
  workspace: LocalWorkspace,
  settings: RuntimeSettings = DEFAULT_SETTINGS,
  input: { mode?: 'unstaged' | 'staged' | 'all'; paths?: string[] } = {},
) {
  const mode = input.mode ?? 'unstaged'
  const deadline = Date.now() + settings.gitReadTimeoutMs
  const root = await assertWorkspaceGitRoot(workspace)
  const warnings: Array<{ path?: string; code: string }> = []
  let skippedFileCount = 0
  let truncated = false
  let diff = ''
  let fileCount = 0
  const requested = input.paths && new Set(input.paths)
  for (const file of requested ?? []) assertSafeRelativePath(file)
  /** 所有子进程共享操作截止时间，不为每批重置超时。 */
  function remaining() {
    const time = deadline - Date.now()
    if (time <= 0) throw Error('GIT_READ_TIMEOUT')
    return time
  }
  async function run(args: string[], maxBuffer = 32 * 1024 * 1024) {
    return (
      await exec('git', [...gitArgs, ...args], {
        cwd: root,
        env: gitEnv(),
        timeout: remaining(),
        maxBuffer,
      })
    ).stdout
  }
  const flags = ['--no-ext-diff', '--no-textconv', '--no-renames', '--ignore-submodules=all']
  const base: string[] = ['diff', ...flags]
  if (mode === 'staged') base.push('--cached')
  if (mode === 'all') {
    // Git 空树对象适用于尚未首次提交的仓库，同时支持 SHA-1/SHA-256。
    const head = await run(['rev-parse', '--verify', '--quiet', 'HEAD']).catch(
      (error: { code?: number }) => {
        if (error.code !== 1) throw error
        return ''
      },
    )
    const format = head ? '' : (await run(['rev-parse', '--show-object-format'])).trim()
    base.push(
      head.trim() ||
        createHash(format === 'sha256' ? 'sha256' : 'sha1')
          .update('tree 0\0')
          .digest('hex'),
    )
  }
  const names = (value: string) => [...new Set(value.split('\0').filter(Boolean))]
  const candidates = new Set<string>()
  if (mode !== 'staged') {
    for (const file of names(await run(['ls-files', '-z', '--', '.']))) candidates.add(file)
  }
  if (mode !== 'unstaged') {
    for (const file of names(await run(['diff', ...flags, '--cached', '--name-only', '-z'])))
      candidates.add(file)
  }
  /** 记录排除的候选而不披露敏感路径；限制警告正文，保留准确计数。 */
  function skip(file: string, code: string, sensitive = false) {
    skippedFileCount++
    if (warnings.length < 100) warnings.push({ ...(sensitive ? {} : { path: file }), code })
  }
  /** 删除文件可能连同父目录一起消失；向上核对最近存在的安全目录。 */
  async function validateCandidate(file: string) {
    try {
      const absolute = await resolveSafe(workspace, file)
      if (!(await fs.lstat(absolute)).isFile()) throw Error('GIT_DIFF_NOT_REGULAR_FILE')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      let parent = path.posix.dirname(file)
      for (;;) {
        remaining()
        try {
          const absolute = await resolveSafe(workspace, parent)
          if (!(await fs.lstat(absolute)).isDirectory())
            throw Error('NOT_DIRECTORY', { cause: error })
          return
        } catch (parentError) {
          if ((parentError as NodeJS.ErrnoException).code !== 'ENOENT' || parent === '.')
            throw parentError
          parent = path.posix.dirname(parent)
        }
      }
    }
  }
  const safe: string[] = []
  for (const file of candidates) {
    remaining()
    if (requested && !requested.has(file)) continue
    if (file.split('/').some(isSensitive)) {
      skip(file, 'SENSITIVE_PATH_DENIED', true)
      continue
    }
    try {
      assertSafeRelativePath(file)
      // 已暂存差异只访问索引和 Git 对象，不依赖工作树当前的链接状态。
      if (mode !== 'staged') await validateCandidate(file)
      safe.push(file)
    } catch (error) {
      const code = error instanceof Error ? error.message : ''
      // 仅隔离已知的路径安全异常；工作区整体失效或未知 IO 错误仍终止。
      if (
        [
          'HARD_DENY_HARDLINK',
          'HARD_DENY_SYMLINK',
          'HARD_DENY_SYMLINK_ESCAPE',
          'HARD_DENY_INVALID_PATH',
          'HARD_DENY_PATH_SEGMENT',
          'HARD_DENY_RUNTIME_DATA',
          'HARD_DENY_OUTSIDE_WORKSPACE',
          'SENSITIVE_PATH_DENIED',
          'GIT_DIFF_NOT_REGULAR_FILE',
          'NOT_DIRECTORY',
        ].includes(code)
      ) {
        skip(file, code, code === 'SENSITIVE_PATH_DENIED' || code === 'HARD_DENY_RUNTIME_DATA')
      } else throw error
    }
  }
  // 一个 Git 字面 pathspec 也会匹配子目录。每个候选增加只排除后代的路径规则，
  // 并将索引/HEAD 中的文件与目录替换冲突分批，避免误读未校验后代。
  const sorted = [...candidates].sort()
  const ancestors = new Set<string>()
  for (const file of sorted) {
    let parent = path.posix.dirname(file)
    while (parent !== '.') {
      if (candidates.has(parent)) ancestors.add(parent)
      parent = path.posix.dirname(parent)
    }
  }
  const exactPathspecs = (files: string[]) =>
    files.flatMap((file) => [':(top,literal)' + file, ':(top,literal,exclude)' + file + '/'])
  /** 分批限制 Windows 命令行长度；文件/目录替换冲突单独处理。 */
  function batches(files: string[]) {
    const groups: string[][] = []
    let group: string[] = []
    let length = 0
    for (const file of files) {
      if (group.length && (ancestors.has(file) || length + file.length * 4 + 80 > 12000)) {
        groups.push(group)
        group = []
        length = 0
      }
      if (ancestors.has(file)) {
        groups.push([file])
        continue
      }
      group.push(file)
      length += file.length * 4 + 80
    }
    if (group.length) groups.push(group)
    return groups
  }
  const changed = new Set<string>()
  for (const batch of batches(safe)) {
    // 防止目录型 pathspec 意外展开到其他未校验文件，候选已确认是普通文件或删除路径。
    const allowed = new Set(batch)
    for (const file of names(
      await run([...base, '--name-only', '-z', '--', ...exactPathspecs(batch)]),
    )) {
      if (!allowed.has(file)) throw Error('HARD_DENY_INVALID_PATH')
      changed.add(file)
    }
    if (changed.size > settings.gitDiffMaxFiles) throw Error('GIT_TOO_MANY_FILES')
  }
  /** 完整补丁按批读取；超限时拆批保留可完整返回的前缀，不返回半截补丁。 */
  async function append(batch: string[]): Promise<void> {
    if (truncated || !batch.length) return
    const limit = settings.gitDiffLimitBytes - Buffer.byteLength(diff)
    if (limit <= 0) {
      truncated = true
      return
    }
    if (mode !== 'staged') {
      for (const file of batch) {
        remaining()
        await validateCandidate(file)
      }
    }
    try {
      const patch = await run([...base, '--', ...exactPathspecs(batch)], limit)
      if (Buffer.byteLength(patch) > limit) {
        truncated = true
        return
      }
      diff += patch
      fileCount += (patch.match(/^diff --(?:git|cc|combined) /gm) ?? []).length
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw error
      if (batch.length === 1) {
        truncated = true
        return
      }
      const mid = Math.floor(batch.length / 2)
      await append(batch.slice(0, mid))
      await append(batch.slice(mid))
    }
  }
  for (const batch of batches([...changed])) await append(batch)
  if (truncated) warnings.push({ code: 'GIT_DIFF_OUTPUT_LIMIT' })
  return {
    diff,
    mode,
    complete: !skippedFileCount && !truncated,
    truncated,
    fileCount,
    skippedFileCount,
    warnings,
  }
}

export const gitDiffOperation = {
  async validate(workspace, raw) {
    ToolInputs['git.diff'].parse(raw)
    await assertWorkspaceGitRoot(workspace)
  },
  approval(_workspace, raw) {
    const payload = ToolInputs['git.diff'].parse(raw)
    const mode = { unstaged: '未暂存', staged: '已暂存', all: '全部' }[payload.mode]
    const preview =
      '读取' +
      mode +
      '变更差异' +
      (payload.paths ? '（' + payload.paths.length + ' 个指定文件）' : '')
    return { path: 'Git 工作区 Diff', preview, externalDetails: preview }
  },
  execute(workspace, raw, settings) {
    return gitDiff(workspace, settings, ToolInputs['git.diff'].parse(raw))
  },
} satisfies OperationHandler
