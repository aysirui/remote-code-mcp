import { ToolInputs } from '@rcm/protocol'

import { bounded } from '../../core/result'
import type { GitSession } from '../../core/session'
import { defineSessionQuery } from '../../core/session-operation'

export async function gitBranchList(session: GitSession, raw: unknown) {
  const settings = session.settings
  const bytes = settings.gitStatusLimitBytes
  const limit = (n: number) => Math.min(n, settings.fileListMaxEntries)
  const { scope, limit: count } = ToolInputs['git.branch_list'].parse(raw)
  const prefixes =
    scope === 'all'
      ? ['refs/heads', 'refs/remotes']
      : [scope === 'local' ? 'refs/heads' : 'refs/remotes']
  const rows = (
    await session.run([
      'for-each-ref',
      '--sort=refname',
      '--format=%(refname)%00%(objectname)%00%(HEAD)%00%(upstream:short)',
      ...prefixes,
    ])
  )
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [name, hash, current, upstream] = line.split('\0')
      return {
        name: name.replace(/^refs\/(?:heads|remotes)\//, ''),
        hash,
        current: current === '*',
        ...(upstream ? { upstream } : {}),
      }
    })
  const { items, ...state } = bounded(rows, limit(count), bytes)
  return { branches: items, ...state }
}

export const gitBranchListOperation = defineSessionQuery('git.branch_list', gitBranchList)
