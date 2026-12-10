import { ToolInputs } from '@rcm/protocol'

import type { MutationContext } from '../../core/mutation-plan'
import { assertAncestor } from '../../core/references'
import { definePlannedMutation } from '../../core/session-operation'

import { resolveIntegrationTarget } from './target'

export async function planMerge(context: MutationContext, raw: unknown) {
  const { session, plan, snapshot, current, head } = context
  const { ref } = ToolInputs['git.merge'].parse(raw)
  const { hash, parents } = await resolveIntegrationTarget(context, ref)
  await assertAncestor(session, head, hash)
  await snapshot([hash, ...parents])
  return plan(ref, '目标提交：' + hash + '\n仅允许快进合并。', async () => {
    try {
      await session.run(['merge', '--ff-only', '--no-edit', '--no-overwrite-ignore', hash])
    } catch {
      throw Error('GIT_CONFLICT')
    }
    return current()
  })
}

export const gitMergeOperation = definePlannedMutation('git.merge', planMerge)
