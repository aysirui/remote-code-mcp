import { ToolInputs } from '@rcm/protocol'

import type { MutationContext } from '../../core/mutation-plan'
import { definePlannedMutation } from '../../core/session-operation'

import { resolveIntegrationTarget } from './target'

export async function planCherryPick(context: MutationContext, raw: unknown) {
  const { session, plan, snapshot, current } = context
  const { ref } = ToolInputs['git.cherry_pick'].parse(raw)
  const { hash, parents } = await resolveIntegrationTarget(context, ref)
  if (parents.length > 1) throw Error('GIT_UNSAFE_TREE')
  await snapshot([hash, ...parents])
  return plan(ref, '目标提交：' + hash + '\n要求干净工作树；发生冲突时在本机解决。', async () => {
    try {
      await session.run(['cherry-pick', '--no-edit', hash])
    } catch {
      throw Error('GIT_CONFLICT')
    }
    return current()
  })
}

export const gitCherryPickOperation = definePlannedMutation('git.cherry_pick', planCherryPick)
