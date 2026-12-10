import { ToolInputs } from '@rcm/protocol'

import type { MutationContext } from '../../core/mutation-plan'
import { assertAncestor, exactRef } from '../../core/references'
import { definePlannedMutation } from '../../core/session-operation'

export async function planBranchDelete(context: MutationContext, raw: unknown) {
  const { session, state, plan, branch, head } = context
  const { name } = ToolInputs['git.branch_delete'].parse(raw)
  const target = 'refs/heads/' + name
  const hash = await exactRef(session, target)
  if (name === branch) throw Error('GIT_OPERATION_IN_PROGRESS')
  await assertAncestor(session, hash, head)
  state.target = target
  state.hash = hash
  return plan(name, '删除本地引用：' + target + '\n对象：' + hash, async () => {
    // 使用带旧对象 ID 的原子删除，不接受强制删除参数。
    await session.run(['update-ref', '--no-deref', '-d', target, hash])
    return { name, deleted: true }
  })
}

export const gitBranchDeleteOperation = definePlannedMutation('git.branch_delete', planBranchDelete)
