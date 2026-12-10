import { ToolInputs } from '@rcm/protocol'

import type { MutationContext } from '../../core/mutation-plan'
import { exactRef } from '../../core/references'
import { definePlannedMutation } from '../../core/session-operation'

import { assertPushHistory } from './history'
import { resolveRemoteTarget } from './target'

export async function planPush(context: MutationContext, raw: unknown) {
  const { session, state, plan } = context
  const { remote, branch } = ToolInputs['git.push'].parse(raw)
  const target = await resolveRemoteTarget(context, remote, branch, true)
  const hash = await exactRef(session, target.source)
  state.source = hash
  await assertPushHistory(session, hash)
  return plan(
    remote + '/' + branch,
    '远程：' +
      target.url +
      '\n分支：' +
      branch +
      '\n普通推送可达提交及对象，不允许强制推送。请确认提交内容没有秘密。',
    async () => {
      await session.run(
        [
          'push',
          '--porcelain',
          '--no-verify',
          '--no-follow-tags',
          '--recurse-submodules=no',
          target.url,
          hash + ':' + target.source,
        ],
        128 * 1024,
      )
      return { remote, branch, hash }
    },
  )
}

export const gitPushOperation = definePlannedMutation('git.push', planPush)
