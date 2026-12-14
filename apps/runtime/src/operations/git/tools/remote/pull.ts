import { ToolInputs } from '@rcm/protocol'

import type { MutationContext } from '../../core/mutation-plan'
import { assertAncestor } from '../../core/references'
import { definePlannedMutation } from '../../core/session-operation'
import { indexFingerprint, type worktreeSnapshot } from '../worktree/snapshot'

import { fetchBranch, remoteApprovalDetails, resolveRemoteTarget } from './target'

export async function planPull(context: MutationContext, raw: unknown) {
  const { session, state, plan, head, branch, snapshot } = context
  const { remote, branch: targetBranch } = ToolInputs['git.pull'].parse(raw)
  const target = await resolveRemoteTarget(context, remote, targetBranch)
  if (!branch || branch !== targetBranch) throw Error('GIT_INVALID_REF')
  await snapshot([])
  return plan(
    remote + '/' + targetBranch,
    '远程仓库：' +
      remote +
      '\n目标仓库：' +
      target.display +
      '\n分支：' +
      targetBranch +
      '\n先获取远端分支，再校验安全路径并仅快进合并；失败时获取的远程引用可能已更新。',
    async (onProgress) => {
      onProgress?.('fetching')
      const hash = await fetchBranch(session, target, () => onProgress?.('fetched'))
      if ((await session.ref('HEAD')) !== head || (await session.currentBranch()) !== branch)
        throw Error('GIT_STATE_CHANGED_DURING_APPROVAL')
      const old = state.worktree as Awaited<ReturnType<typeof worktreeSnapshot>>
      if ((await indexFingerprint(session)) !== old.index)
        throw Error('GIT_STATE_CHANGED_DURING_APPROVAL')
      await assertAncestor(session, head, hash)
      await snapshot([hash])
      onProgress?.('merging')
      await session.run(['merge', '--ff-only', '--no-edit', '--no-overwrite-ignore', hash])
      onProgress?.('merged')
      return { remote, branch: targetBranch, hash }
    },
    remoteApprovalDetails(target),
  )
}

export const gitPullOperation = definePlannedMutation('git.pull', planPull)
