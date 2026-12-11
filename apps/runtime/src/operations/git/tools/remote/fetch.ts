import { ToolInputs } from '@rcm/protocol'

import type { MutationContext } from '../../core/mutation-plan'
import { definePlannedMutation } from '../../core/session-operation'

import { fetchBranch, resolveRemoteTarget } from './target'

export async function planFetch(context: MutationContext, raw: unknown) {
  const { session, plan } = context
  const { remote, branch } = ToolInputs['git.fetch'].parse(raw)
  const target = await resolveRemoteTarget(context, remote, branch)
  return plan(
    remote + '/' + branch,
    '远程：' +
      target.display +
      '\n分支：' +
      branch +
      '\n只获取指定分支并更新远程跟踪引用，不修改工作树。',
    async () => {
      const hash = await fetchBranch(session, target)
      return { remote, branch, hash }
    },
  )
}

export const gitFetchOperation = definePlannedMutation('git.fetch', planFetch)
