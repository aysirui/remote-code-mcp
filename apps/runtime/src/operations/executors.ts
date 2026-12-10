import { DEFAULT_SETTINGS, type RpcRequest, type ToolOutput, ToolOutputs } from '@rcm/protocol'

import { type LocalWorkspace, policyForOperation } from '../workspace/state'

import { operationHandler } from './dispatch'
import type { ExecutionContext } from './operation'

/** 工作区访问权限的唯一校验入口，供请求处理和执行器复用。 */
export function assertRequestAccess(w: LocalWorkspace, req: RpcRequest): void {
  if (req.workspaceId !== w.id) throw Error('WORKSPACE_ID_MISMATCH')
  if (req.deadlineAt < Date.now()) throw Error('REQUEST_EXPIRED')
  if (!w.enabled) throw Error('WORKSPACE_DISABLED')
  if (policyForOperation(w, req.operation) === 'deny') throw Error('POLICY_DENIED')
}

/** 审批前的无副作用安全检查由所属领域负责。 */
export async function validateOperationSafety(w: LocalWorkspace, req: RpcRequest): Promise<void> {
  await operationHandler(req.operation).validate(
    w,
    req.payload,
    req.settings ?? DEFAULT_SETTINGS,
    req.deadlineAt,
  )
}

/** 统一访问校验、领域调用和 RPC 输出契约校验；不包含工具专属分支。 */
export async function execute(
  w: LocalWorkspace,
  req: RpcRequest,
  context: ExecutionContext = {},
): Promise<ToolOutput> {
  assertRequestAccess(w, req)
  await validateOperationSafety(w, req)
  const settings = req.settings ?? DEFAULT_SETTINGS
  const data = await operationHandler(req.operation).execute(w, req.payload, settings, {
    ...context,
    requestId: req.id,
    deadline: req.deadlineAt,
    notifyResult: req.notifyApproval === true,
  })
  const result = ToolOutputs[req.operation].safeParse(data)
  if (!result.success) throw Error('INVALID_TOOL_RESULT')
  return result.data
}
