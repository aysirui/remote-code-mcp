import { ToolInputs } from '@rcm/protocol'

import type { MutationContext } from '../../core/mutation-plan'
import { definePlannedMutation } from '../../core/session-operation'

import { resolveStash, validateStashApply } from './target'

export async function planStashApply(context: MutationContext, raw: unknown) {
  const { session, plan } = context
  const { index } = ToolInputs['git.stash_apply'].parse(raw)
  const { ref, hash } = await resolveStash(context, index)
  await validateStashApply(context, hash)
  return plan(
    ref,
    '储藏对象：' + hash + '\n应用储藏可能出现冲突，失败时需在本机处理。',
    async () => {
      try {
        await session.run(['stash', 'apply', hash])
      } catch {
        throw Error('GIT_CONFLICT')
      }
      return { hash, applied: true }
    },
  )
}

export const gitStashApplyOperation = definePlannedMutation('git.stash_apply', planStashApply)
