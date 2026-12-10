import { ToolInputs } from '@rcm/protocol'

import type { MutationContext } from '../../core/mutation-plan'
import { definePlannedMutation } from '../../core/session-operation'

export async function planTagCreate(context: MutationContext, raw: unknown) {
  const { session, state, plan } = context
  const { name, ref } = ToolInputs['git.tag_create'].parse(raw)
  const target = 'refs/tags/' + name
  await session.checkName(target)
  if (await session.exactRef(target)) throw Error('GIT_REF_EXISTS')
  const hash = await session.ref(ref)
  state.target = target
  state.hash = hash
  return plan(name, '来源提交：' + hash, async () => {
    await session.run(['update-ref', '--no-deref', target, hash, '0'.repeat(hash.length)])
    return { name, hash }
  })
}

export const gitTagCreateOperation = definePlannedMutation('git.tag_create', planTagCreate)
