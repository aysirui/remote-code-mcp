import { ToolInputs } from '@rcm/protocol'

import { assertSafeRelativePath } from '../../../../workspace/filesystem/path-safety'
import { exactPaths, regularMode, safePath } from '../../core/pathspec'
import type { GitSession } from '../../core/session'
import { splitNul } from '../../core/session'
import { defineSessionQuery } from '../../core/session-operation'

export async function gitShow(session: GitSession, raw: unknown) {
  const settings = session.settings
  const { ref, paths } = ToolInputs['git.show'].parse(raw)
  for (const file of paths ?? []) assertSafeRelativePath(file)
  const hash = await session.ref(ref)
  const [author, date, subject, parentsRaw] = (
    await session.run(['show', '-s', '--format=%an%x00%aI%x00%s%x00%P', hash], 64 * 1024)
  )
    .trimEnd()
    .split('\0')
  const parents = parentsRaw ? parentsRaw.split(' ') : []
  const commit = {
    hash,
    author: author.slice(0, 300),
    date,
    subject: subject.slice(0, 300),
    parents,
  }
  const before = parents.length ? await session.tree(parents[0]) : []
  const after = await session.tree(hash)
  const entries = new Map([...before, ...after].map((item) => [item.path, item]))
  const unsafe = new Set(
    [...before, ...after]
      .filter((item) => !regularMode(item.mode) || !safePath(item.path))
      .map((item) => item.path),
  )
  const args = parents.length
    ? ['diff', parents[0], hash]
    : ['diff-tree', '--root', '--no-commit-id', '-r', '-p', hash]
  const flags = ['--no-ext-diff', '--no-textconv', '--no-renames', '--ignore-submodules=all']
  const names = [
    ...new Set(splitNul(await session.run([...args, ...flags, '--name-only', '-z', '--']))),
  ]
  let skippedCount = 0,
    truncated = false,
    diff = ''
  const files: string[] = []
  for (const file of names) {
    if (paths && !paths.includes(file)) continue
    if (!entries.has(file) || unsafe.has(file) || !safePath(file)) {
      skippedCount++
      continue
    }
    if (files.length >= settings.gitDiffMaxFiles) {
      truncated = true
      break
    }
    const remaining = settings.gitDiffLimitBytes - Buffer.byteLength(diff)
    if (remaining <= 0) {
      truncated = true
      break
    }
    try {
      const patch = await session.run([...args, ...flags, '--', ...exactPaths([file])], remaining)
      if (Buffer.byteLength(patch) > remaining) {
        truncated = true
        break
      }
      diff += patch
      files.push(file)
    } catch (error) {
      if ((error as Error).message !== 'GIT_OUTPUT_LIMIT') throw error
      truncated = true
      break
    }
  }
  return { commit, files, diff, skippedCount, truncated, complete: !skippedCount && !truncated }
}

export const gitShowOperation = defineSessionQuery('git.show', gitShow)
