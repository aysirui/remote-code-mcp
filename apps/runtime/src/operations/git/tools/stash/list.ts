import { ToolInputs } from '@rcm/protocol'

import { bounded } from '../../core/result'
import type { GitSession } from '../../core/session'
import { defineSessionQuery } from '../../core/session-operation'

export async function gitStashList(session: GitSession, raw: unknown) {
  const settings = session.settings
  const bytes = settings.gitStatusLimitBytes
  const { limit: count } = ToolInputs['git.stash_list'].parse(raw)
  const rows = (
    await session.run([
      'stash',
      'list',
      '--format=%H%x00%s',
      '-n',
      String(Math.min(count, settings.gitLogMaxEntries) + 1),
    ])
  )
    .split('\n')
    .filter(Boolean)
    .map((line, index) => {
      const [hash, subject] = line.split('\0')
      return { index, hash, subject: subject.slice(0, 300) }
    })
  const { items, ...state } = bounded(rows, Math.min(count, settings.gitLogMaxEntries), bytes)
  return { stashes: items, ...state }
}

export const gitStashListOperation = defineSessionQuery('git.stash_list', gitStashList)
