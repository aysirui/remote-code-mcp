import type { RpcRequest } from '@rcm/protocol'

import { commandRequiresApproval } from '../operations/command/command-policy'
import { type LocalWorkspace, policyForOperation } from '../workspace/state'

/** 命令的未知或高风险需要强制审批；其他操作按所属类别策略。 */
export async function requiresApproval(
  workspace: LocalWorkspace,
  req: RpcRequest,
): Promise<boolean> {
  if (req.operation === 'command.run') return commandRequiresApproval(workspace, req.payload)
  return policyForOperation(workspace, req.operation) === 'approval'
}
