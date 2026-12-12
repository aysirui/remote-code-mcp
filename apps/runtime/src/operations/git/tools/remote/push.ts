import { ToolInputs } from '@rcm/protocol'

import type { MutationContext } from '../../core/mutation-plan'
import { exactRef } from '../../core/references'
import { definePlannedMutation } from '../../core/session-operation'

import { runRemote } from './remote-error'
import { assertRemoteTarget, remoteApprovalDetails, resolveRemoteTarget } from './target'

export async function planPush(context: MutationContext, raw: unknown) {
  const { session, state, plan } = context
  const { remote, branch } = ToolInputs['git.push'].parse(raw)
  const target = await resolveRemoteTarget(context, remote, branch, true)
  const hash = await exactRef(session, target.source)
  state.source = hash
  return plan(
    remote + '/' + branch,
    '远程仓库：' +
      remote +
      '\n目标仓库：' +
      target.display +
      '\n分支：' +
      branch +
      '\n提交：' +
      hash +
      '\n普通推送可达提交及对象，不允许强制推送。请确认完整历史与目标仓库，不包含秘密。',
    async () => {
      await assertRemoteTarget(session, target, true)
      await runRemote(() =>
        session.run(
          [
            '-c',
            'remote.' + remote + '.mirror=false',
            'push',
            '--porcelain',
            '--no-verify',
            '--no-follow-tags',
            '--recurse-submodules=no',
            target.remote,
            hash + ':' + target.source,
          ],
          128 * 1024,
        ),
      )
      return { remote, branch, hash }
    },
    remoteApprovalDetails(target, hash),
  )
}

export const gitPushOperation = definePlannedMutation('git.push', planPush)
