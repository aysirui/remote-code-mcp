import fs from 'node:fs/promises'
import path from 'node:path'

import { measureFile } from '../../../../workspace/filesystem/io'
import { assertSafeRelativePath, resolveSafe } from '../../../../workspace/filesystem/path-safety'
import { regularMode } from '../../core/pathspec'
import { digest, exists, type GitSession, objectId, splitNul } from '../../core/session'

export async function indexEntries(session: GitSession) {
  const rows = splitNul(await session.run(['ls-files', '--stage', '-z']))
  return rows.map((row) => {
    const match = /^(\d+) ([a-f0-9]+) ([0-3])\t([\s\S]+)$/.exec(row)
    if (!match || !objectId.test(match[2]) || match[3] !== '0') throw Error('GIT_UNSAFE_TREE')
    return { mode: match[1], hash: match[2], path: match[4] }
  })
}

export async function indexFingerprint(session: GitSession) {
  const file = path.join(session.metadata, 'index')
  const stat = await exists(file)
  if (!stat) return ''
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1 || stat.size > 32 * 1024 * 1024)
    throw Error('GIT_UNSAFE_REPOSITORY')
  return digest(await fs.readFile(file))
}

/** Git 工作树写入比元数据查询严格：不能修改任何链接，也不能覆盖未跟踪路径。 */
async function inspectPath(session: GitSession, file: string, tracked: boolean) {
  assertSafeRelativePath(file)
  const filename = path.join(session.root, file)
  let candidate = file
  for (;;) {
    try {
      const target = await resolveSafe(session.workspace, candidate, false, 'metadata')
      const stat = await fs.lstat(target)
      if (candidate !== file) {
        if (!stat.isDirectory()) throw Error('GIT_UNSAFE_TREE')
        return undefined
      }
      if (!tracked || !stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1)
        throw Error('GIT_UNSAFE_TREE')
      return { filename, size: stat.size }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || candidate === '.') throw error
      candidate = path.posix.dirname(candidate)
    }
  }
}

export async function worktreeSnapshot(
  session: GitSession,
  targets: string[],
  options: { clean?: boolean; selected?: string[] } = {},
) {
  await session.assertIdle()
  const index = await indexEntries(session)
  const head = await session.ref('HEAD')
  const current = await session.tree(head)
  const targetTrees = await Promise.all([...new Set(targets)].map((hash) => session.tree(hash)))
  const entries = [...index, ...current, ...targetTrees.flat()]
  const tracked = new Set([...index, ...current].map((item) => item.path))
  const selected = options.selected && new Set(options.selected)
  const files = [
    ...new Set(
      entries.filter((item) => !selected || selected.has(item.path)).map((item) => item.path),
    ),
  ].sort()
  if (selected && files.length !== selected.size) throw Error('GIT_UNSAFE_TREE')
  if (files.length > session.settings.gitDiffMaxFiles) throw Error('GIT_TOO_MANY_FILES')
  const pathSet = new Set(files)
  for (const entry of entries) {
    if (selected && !selected.has(entry.path)) continue
    assertSafeRelativePath(entry.path)
    if (!regularMode(entry.mode)) throw Error('GIT_UNSAFE_TREE')
  }
  // 文件/目录互换及大小写冲突可能让 Git 展开未验证的后代，保守拒绝。
  const normalized = new Set<string>()
  for (const file of files) {
    const key =
      process.platform === 'win32' || process.platform === 'darwin' ? file.toLowerCase() : file
    if (normalized.has(key)) throw Error('GIT_UNSAFE_TREE')
    normalized.add(key)
    let parent = path.posix.dirname(file)
    while (parent !== '.') {
      if (pathSet.has(parent)) throw Error('GIT_UNSAFE_TREE')
      parent = path.posix.dirname(parent)
    }
  }
  const snapshot: Array<{ path: string; hash?: string }> = []
  let total = 0
  for (const file of files) {
    session.remaining()
    const found = await inspectPath(session, file, tracked.has(file))
    if (!found) {
      snapshot.push({ path: file })
      continue
    }
    if (found.size > session.settings.gitAddFileLimitBytes) throw Error('GIT_ADD_FILE_TOO_LARGE')
    total += found.size
    if (total > session.settings.gitAddTotalLimitBytes) throw Error('GIT_ADD_TOTAL_TOO_LARGE')
    const content = await measureFile(
      session.workspace,
      file,
      session.settings.gitAddFileLimitBytes,
    )
    snapshot.push({ path: file, hash: content.sha256 })
  }
  // 只在验证整个当前树后才运行 status，避免未校验链接被 Git 读取。
  if (
    options.clean &&
    (
      await session.run([
        'status',
        '--porcelain=v1',
        '-z',
        '--untracked-files=all',
        '--ignore-submodules=none',
      ])
    ).length
  )
    throw Error('GIT_DIRTY_WORKTREE')
  return {
    head,
    fingerprint: digest(JSON.stringify(snapshot)),
    index: await indexFingerprint(session),
  }
}
