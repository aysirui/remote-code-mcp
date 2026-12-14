import { type GitOperation, type GitRemoteProgress, OperationDefinitions } from '@rcm/protocol'

import { worktreeSnapshot } from '../tools/worktree/snapshot'

import { digest, type GitSession } from './session'

export type MutationPlan = {
  fingerprint: string
  path: string
  preview: string
  /** 由领域显式提供的外部审批摘要，不复用本机完整预览。 */
  externalDetails?: string
  execute: (onProgress?: (progress: GitRemoteProgress) => void) => Promise<unknown>
}

export async function createMutationContext(session: GitSession, operation: GitOperation) {
  await session.assertIdle()
  const head = await session.ref('HEAD')
  const branch = await session.currentBranch()
  const state: Record<string, unknown> = { head, branch, config: session.configHash }
  const plan = (
    path: string,
    detail: string,
    execute: MutationPlan['execute'],
    externalDetails?: string,
  ): MutationPlan => ({
    path,
    preview: OperationDefinitions[operation].summary + '\n' + detail,
    fingerprint: digest(JSON.stringify(state)),
    execute,
    externalDetails,
  })
  const snapshot = async (targets: string[], clean = true, selected?: string[]) => {
    state.worktree = await worktreeSnapshot(session, targets, { clean, selected })
  }
  const current = async () => ({ hash: await session.ref('HEAD') })
  return { session, head, branch, state, plan, snapshot, current }
}

export type MutationContext = Awaited<ReturnType<typeof createMutationContext>>
