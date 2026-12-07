import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import { DEFAULT_SETTINGS, GitCommitReceiptSchema, type RuntimeSettings } from '@rcm/protocol'

import { measureFile } from '../../workspace/io'
import { assertSafeRelativePath, isSensitive, resolveSafe } from '../../workspace/path-safety'
import type { LocalWorkspace } from '../../workspace/state'

const exec = promisify(execFile)
const nullDevice = process.platform === 'win32' ? 'NUL' : '/dev/null'

/**
 * 固定 Git 配置：禁用外部 diff、fsmonitor、hooks 和签名。
 * 所有 Git 工具只调用内置子命令，不接受任意参数或 Shell。
 */
const gitArgs = [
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
const gitEnv = () => ({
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
async function assertNoGitFilters(root: string) {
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

/** 返回当前分支和非敏感文件状态；过滤密钥目录及凭据文件名。 */
export async function gitStatus(
  workspace: LocalWorkspace,
  settings: RuntimeSettings = DEFAULT_SETTINGS,
) {
  const root = await assertWorkspaceGitRoot(workspace)
  const { stdout } = await exec(
    'git',
    [...gitArgs, 'status', '--short', '--branch', '-z', '--no-renames', '--ignore-submodules=all'],
    {
      cwd: root,
      env: gitEnv(),
      timeout: settings.gitReadTimeoutMs,
      maxBuffer: settings.gitStatusLimitBytes,
    },
  )
  const entries = stdout
    .split('\0')
    .filter(Boolean)
    .filter((line) => {
      if (line.startsWith('## ')) return true
      try {
        assertSafeRelativePath(line.slice(3).replace(/\/$/, ''))
        return true
      } catch {
        return false
      }
    })
  return entries.length ? entries.join('\n') + '\n' : ''
}

/** 返回最近提交的精简元数据；不返回文件列表、补丁或仓库绝对路径。 */
export async function gitLog(
  workspace: LocalWorkspace,
  limit = 10,
  settings: RuntimeSettings = DEFAULT_SETTINGS,
) {
  if (!Number.isInteger(limit) || limit < 1 || limit > settings.gitLogMaxEntries)
    throw Error('INVALID_GIT_LOG_LIMIT')
  const root = await assertWorkspaceGitRoot(workspace)
  const { stdout } = await exec(
    'git',
    [
      ...gitArgs,
      '--no-pager',
      'log',
      '-n',
      String(limit),
      '--date=short',
      '--format=%h%x09%ad%x09%an%x09%s',
    ],
    {
      cwd: root,
      env: gitEnv(),
      timeout: settings.gitReadTimeoutMs,
      maxBuffer: Math.max(128 * 1024, settings.gitLogMaxEntries * 1024),
    },
  )
  return stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [hash, date, author, ...subject] = line.split('\t')
      return { hash, date, author, subject: subject.join('\t').slice(0, 300) }
    })
}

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

/** 读取暂存区文件清单并执行数量、路径和敏感文件 Hard Deny。 */
async function stagedPaths(root: string, settings: RuntimeSettings): Promise<string[]> {
  const { stdout } = await exec('git', [...gitArgs, 'diff', '--cached', '--name-only', '-z'], {
    cwd: root,
    env: gitEnv(),
    timeout: 5000,
    maxBuffer: Math.max(128 * 1024, settings.gitCommitMaxFiles * 512),
  })
  const files = stdout.split('\0').filter(Boolean)
  if (!files.length) throw Error('GIT_NOTHING_STAGED')
  if (files.length > settings.gitCommitMaxFiles || files.some((file) => file.length > 500))
    throw Error('GIT_TOO_MANY_STAGED_FILES')
  for (const file of files) {
    assertSafeRelativePath(file)
    if (file.split('/').some(isSensitive)) throw Error('HARD_DENY_SENSITIVE_GIT_PATH')
  }
  return files
}

/** 暂存前读取普通文件内容并计算 SHA-256，作为审批期间的资源指纹。 */
async function addSnapshot(workspace: LocalWorkspace, files: string[], settings: RuntimeSettings) {
  if (!Array.isArray(files) || files.length < 1 || files.length > settings.gitAddMaxFiles)
    throw Error('GIT_TOO_MANY_FILES')
  const root = await assertWorkspaceGitRoot(workspace)
  await assertNoGitFilters(root)
  const seen = new Set<string>()
  let totalBytes = 0
  const entries: Array<{ path: string; size: number; sha256: string }> = []
  for (const file of files) {
    assertSafeRelativePath(file)
    if (seen.has(file)) throw Error('DUPLICATE_GIT_ADD_PATH')
    seen.add(file)
    const absolute = await resolveSafe(workspace, file)
    const stat = await fs.lstat(absolute)
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error('GIT_ADD_REGULAR_FILES_ONLY')
    if (stat.size > settings.gitAddFileLimitBytes) throw Error('GIT_ADD_FILE_TOO_LARGE')
    totalBytes += stat.size
    if (totalBytes > settings.gitAddTotalLimitBytes) throw Error('GIT_ADD_TOTAL_TOO_LARGE')
    const content = await measureFile(workspace, file, settings.gitAddFileLimitBytes)
    entries.push({
      path: file,
      ...content,
    })
  }
  entries.sort((a, b) => a.path.localeCompare(b.path))
  const fingerprint = createHash('sha256').update(JSON.stringify(entries)).digest('hex')
  return { root, entries, fingerprint }
}

/** 对当前暂存区计算 Tree 与文件清单指纹，防止审批等待期间替换提交内容。 */
async function commitSnapshot(workspace: LocalWorkspace, settings: RuntimeSettings) {
  const root = await assertWorkspaceGitRoot(workspace)
  await assertNoGitFilters(root)
  const files = await stagedPaths(root, settings)
  const { stdout: tree } = await exec('git', [...gitArgs, 'write-tree'], {
    cwd: root,
    env: gitEnv(),
    timeout: 5000,
    maxBuffer: 16 * 1024,
  })
  const fingerprint = createHash('sha256')
    .update(tree.trim() + '\0' + files.join('\0'))
    .digest('hex')
  return { root, files, tree: tree.trim(), fingerprint }
}

/** 审批时显示精确文件列表，并绑定文件内容快照，避免等待审批期间换内容。 */
export async function gitApprovalContext(
  workspace: LocalWorkspace,
  operation: string,
  payload: unknown,
  settings: RuntimeSettings = DEFAULT_SETTINGS,
) {
  if (operation === 'git.add') {
    const data = payload as { paths: string[] }
    const snapshot = await addSnapshot(workspace, data.paths, settings)
    return {
      path: snapshot.entries.map((entry) => entry.path).join(', '),
      preview:
        `暂存以下普通文件（单文件最大 ${settings.gitAddFileLimitBytes} 字节，总计最大 ${settings.gitAddTotalLimitBytes} 字节）：\n` +
        snapshot.entries.map((entry) => entry.path + ' (' + entry.size + ' bytes)').join('\n'),
      fingerprint: snapshot.fingerprint,
    }
  }
  if (operation === 'git.commit') {
    const snapshot = await commitSnapshot(workspace, settings)
    const message = (payload as { message: string }).message
    return {
      path: snapshot.files.join(', '),
      preview: '提交当前已暂存文件：\n' + snapshot.files.join('\n') + '\n\n提交说明：\n' + message,
      fingerprint: snapshot.fingerprint,
    }
  }
  throw Error('UNSUPPORTED_GIT_APPROVAL')
}

/** 将指定的普通文件加入暂存区；不接受目录、路径通配符或 Git pathspec magic。 */
export async function gitAdd(
  workspace: LocalWorkspace,
  files: string[],
  expectedFingerprint?: string,
  settings: RuntimeSettings = DEFAULT_SETTINGS,
) {
  const snapshot = await addSnapshot(workspace, files, settings)
  if (expectedFingerprint && snapshot.fingerprint !== expectedFingerprint)
    throw Error('GIT_STATE_CHANGED_DURING_APPROVAL')
  // Windows 的命令行容量是平台硬限制，长路径时须分次暂存，避免仅按文件数判断。
  if (
    process.platform === 'win32' &&
    files.reduce((total, file) => total + file.length * 2 + 4, 0) > 30_000
  )
    throw Error('GIT_TOO_MANY_FILES')
  const { stdout, stderr } = await exec(
    'git',
    [...gitArgs, 'add', '--', ...snapshot.entries.map((entry) => entry.path)],
    {
      cwd: snapshot.root,
      env: gitEnv(),
      timeout: settings.gitAddTimeoutMs,
      maxBuffer: 64 * 1024,
    },
  )
  return {
    staged: snapshot.entries.map((entry) => entry.path),
    output: (stdout + stderr).slice(0, 2000),
  }
}

/** 仅提交当前暂存区；禁用 hooks 和签名，不支持 amend、空提交或任意 Git 参数。 */
export async function gitCommit(
  workspace: LocalWorkspace,
  message: string,
  expectedFingerprint?: string,
  settings: RuntimeSettings = DEFAULT_SETTINGS,
  notifyResult = false,
) {
  if (typeof message !== 'string' || !message.trim() || message.length > 500)
    throw Error('INVALID_GIT_COMMIT_MESSAGE')
  const snapshot = await commitSnapshot(workspace, settings)
  if (expectedFingerprint && snapshot.fingerprint !== expectedFingerprint)
    throw Error('GIT_STATE_CHANGED_DURING_APPROVAL')
  const result = await exec(
    'git',
    [...gitArgs, 'commit', '--no-verify', '--no-gpg-sign', '-m', message.trim()],
    {
      cwd: snapshot.root,
      env: gitEnv(),
      timeout: settings.gitCommitTimeoutMs,
      maxBuffer: 128 * 1024,
    },
  )
  const output = typeof result === 'string' ? result : result.stdout
  // Git 的固定英文提交回执包含操作实际写入的引用及短对象 ID。用该 ID 查询完整对象，
  // 避免提交结束后读取可能已被另一个本地操作移动的 HEAD。
  const summary = notifyResult && /^\[([^\s\]]+)(?: \(root-commit\))? ([a-f0-9]+)\]/.exec(output)
  const gitCommitReceipt = summary
    ? await exec('git', [...gitArgs, 'rev-parse', '--verify', summary[2] + '^{commit}'], {
        cwd: snapshot.root,
        env: gitEnv(),
        timeout: 5000,
        maxBuffer: 1024,
      }).then(
        ({ stdout }) =>
          GitCommitReceiptSchema.safeParse({ branch: summary[1], hash: stdout.trim() }).data,
        () => undefined,
      )
    : undefined
  // 读取通知附加信息失败时，已经成功的提交仍返回成功。
  return {
    committed: snapshot.files,
    tree: snapshot.tree,
    output: output.slice(0, 4000),
    gitCommitReceipt,
  }
}
