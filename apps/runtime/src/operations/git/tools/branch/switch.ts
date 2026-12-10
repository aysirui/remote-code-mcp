import { ToolInputs } from '@rcm/protocol'

import type { MutationContext } from '../../core/mutation-plan'
import { exactRef } from '../../core/references'
import { definePlannedMutation } from '../../core/session-operation'

export async function planSwitch(context: MutationContext, raw: unknown) {
  const { session, state, plan, snapshot, current } = context
  const { name } = ToolInputs['git.switch'].parse(raw)
  const hash = await exactRef(session, 'refs/heads/' + name)
  state.target = hash
  await snapshot([hash])
  return plan(
    name,
    '目标提交：' + hash + '\n仅切换已有本地分支，拒绝覆盖未提交修改。',
    async () => {
      await session.run(['switch', '--no-guess', '--no-overwrite-ignore', '--', name])
      return { branch: name, ...(await current()) }
    },
  )
}

export const gitSwitchOperation = definePlannedMutation('git.switch', planSwitch)
