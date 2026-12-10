import type { RpcRequest } from '@rcm/protocol'

import { operationRequiresApproval } from '../operations/dispatch'
import type { LocalWorkspace } from '../workspace/state'

/** 请求层编排审批，领域负责具体风险决策。 */
export async function requiresApproval(
  workspace: LocalWorkspace,
  req: RpcRequest,
): Promise<boolean> {
  return operationRequiresApproval(workspace, req)
}
