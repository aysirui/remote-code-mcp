import { ToolInputs } from '@rcm/protocol'

import type { MutationContext } from '../../core/mutation-plan'
import { exactRef } from '../../core/references'
import { definePlannedMutation } from '../../core/session-operation'

export async function planTagDelete(context: MutationContext, raw: unknown) {
  const { session, state, plan } = context
  const { name } = ToolInputs['git.tag_delete'].parse(raw)
  const target = 'refs/tags/' + name
  const hash = await exactRef(session, target)

  state.target = target
  state.hash = hash
  return plan(name, '删除本地引用：' + target + '\n对象：' + hash, async () => {
    // 使用带旧对象 ID 的原子删除，不接受强制删除参数。
    await session.run(['update-ref', '--no-deref', '-d', target, hash])
    return { name, deleted: true }
  })
}

export const gitTagDeleteOperation = definePlannedMutation('git.tag_delete', planTagDelete)
