import { ToolInputs } from '@rcm/protocol'

import type { MutationContext } from '../../core/mutation-plan'
import { definePlannedMutation } from '../../core/session-operation'

import { resolveStash } from './target'

export async function planStashDrop(context: MutationContext, raw: unknown) {
  const { session, plan } = context
  const { index } = ToolInputs['git.stash_drop'].parse(raw)
  const { ref, hash } = await resolveStash(context, index)
  return plan(ref, '储藏对象：' + hash + '\n删除后不可保证恢复。', async () => {
    try {
      await session.run(['stash', 'drop', ref])
    } catch {
      throw Error('GIT_CONFLICT')
    }
    return { hash, dropped: true }
  })
}

export const gitStashDropOperation = definePlannedMutation('git.stash_drop', planStashDrop)
