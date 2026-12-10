import type { RpcRequest } from '@rcm/protocol'

import { operationApprovalContext } from '../operations/dispatch'
import type { LocalWorkspace } from '../workspace/state'

/** 使用同一领域审批上下文复核资源指纹，避免审批与执行前校验出现两套规则。 */
export async function verifyApprovalResource(
  workspace: LocalWorkspace,
  req: RpcRequest,
  approvalResourceHash: string | undefined,
) {
  if (approvalResourceHash === undefined) return
  const context = await operationApprovalContext(
    workspace,
    req.operation,
    req.payload,
    req.settings,
  )
  if (context.fingerprint !== approvalResourceHash) throw Error('APPROVAL_RESOURCE_CHANGED')
}
