import { ToolInputs } from '@rcm/protocol'

import { bounded } from '../../core/result'
import type { GitSession } from '../../core/session'
import { defineSessionQuery } from '../../core/session-operation'

export async function gitTagList(session: GitSession, raw: unknown) {
  const settings = session.settings
  const bytes = settings.gitStatusLimitBytes
  const limit = (n: number) => Math.min(n, settings.fileListMaxEntries)
  const { limit: count } = ToolInputs['git.tag_list'].parse(raw)
  const rows = (
    await session.run([
      'for-each-ref',
      '--sort=refname',
      '--format=%(refname:strip=2)%00%(objectname)',
      'refs/tags',
    ])
  )
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [name, hash] = line.split('\0')
      return { name, hash }
    })
  const { items, ...state } = bounded(rows, limit(count), bytes)
  return { tags: items, ...state }
}

export const gitTagListOperation = defineSessionQuery('git.tag_list', gitTagList)
