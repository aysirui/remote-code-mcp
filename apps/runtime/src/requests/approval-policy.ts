import type { RpcRequest } from '@rcm/protocol'

import { type LocalWorkspace, policyForOperation } from '../workspace/state'

/** 所有合法操作统一按所属类别逐次审批，无内置或登记命令例外。 */
export async function requiresApproval(
  workspace: LocalWorkspace,
  req: RpcRequest,
): Promise<boolean> {
  return policyForOperation(workspace, req.operation) === 'approval'
}
