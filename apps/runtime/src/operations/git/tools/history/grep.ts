import { ToolInputs } from '@rcm/protocol'

import { assertSafeRelativePath } from '../../../../workspace/filesystem/path-safety'
import { batches, exactPaths, regularMode, safePath } from '../../core/pathspec'
import { bounded } from '../../core/result'
import type { GitSession } from '../../core/session'
import { defineSessionQuery } from '../../core/session-operation'

export async function gitGrep(session: GitSession, raw: unknown) {
  const settings = session.settings
  const limit = (n: number) => Math.min(n, settings.fileListMaxEntries)
  const input = ToolInputs['git.grep'].parse(raw)
  assertSafeRelativePath(input.path, true)
  const hash = await session.ref(input.ref)
  const candidates = (await session.tree(hash)).filter(
    (item) =>
      input.path === '.' || item.path === input.path || item.path.startsWith(input.path + '/'),
  )
  const files = candidates
    .filter((item) => regularMode(item.mode) && safePath(item.path))
    .map((item) => item.path)
  const skippedCount = candidates.length - files.length
  const matches: Array<{ path: string; line: number; text: string }> = []
  let truncated = false
  for (const batch of batches(files)) {
    const allowed = new Set(batch)
    const output = await session
      .run(
        [
          'grep',
          '-F',
          '-I',
          '-n',
          '-z',
          '--no-textconv',
          '-m',
          String(limit(input.limit) + 1),
          '-e',
          input.query,
          hash,
          '--',
          ...exactPaths(batch),
        ],
        settings.gitDiffLimitBytes,
        true,
      )
      .catch((error) => {
        if ((error as Error).message !== 'GIT_OUTPUT_LIMIT') throw error
        truncated = true
        return ''
      })
    // Git 的 NUL 分隔路径与行号，文本以换行结束。
    for (const record of output.split('\n').filter(Boolean)) {
      const [location, number, ...parts] = record.split('\0')
      const file = location.slice(hash.length + 1)
      if (!location.startsWith(hash + ':') || !allowed.has(file) || !/^\d+$/.test(number))
        throw Error('GIT_UNSAFE_TREE')
      matches.push({ path: file, line: Number(number), text: parts.join('\0') })
      if (matches.length > limit(input.limit)) {
        truncated = true
        break
      }
    }
    if (truncated) break
  }
  const { items, ...state } = bounded(
    matches,
    limit(input.limit),
    settings.gitDiffLimitBytes,
    skippedCount,
  )
  return {
    matches: items,
    ...state,
    truncated: state.truncated || truncated,
    complete: state.complete && !truncated,
  }
}

export const gitGrepOperation = defineSessionQuery('git.grep', gitGrep)
