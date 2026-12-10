import { ToolInputs } from '@rcm/protocol'

import type { MutationContext } from '../../core/mutation-plan'
import { definePlannedMutation } from '../../core/session-operation'

export async function planStashPush(context: MutationContext, raw: unknown) {
  const { session, state, plan, snapshot } = context
  const { message } = ToolInputs['git.stash_push'].parse(raw)
  await snapshot([], false)
  const previous = await session.exactRef('refs/stash')
  state.stash = previous
  return plan(
    'Git 已跟踪文件',
    '储藏已跟踪文件的未提交修改，不包含未跟踪或忽略文件。' + (message ? '\n说明：' + message : ''),
    async () => {
      await session.run(['stash', 'push', ...(message ? ['-m', message] : [])])
      const hash = await session.exactRef('refs/stash')
      if (!hash || hash === previous) throw Error('GIT_NOTHING_TO_STASH')
      return { hash }
    },
  )
}

export const gitStashPushOperation = definePlannedMutation('git.stash_push', planStashPush)
