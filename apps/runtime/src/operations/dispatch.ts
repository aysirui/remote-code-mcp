import { DEFAULT_SETTINGS, type Operation, type RpcRequest } from '@rcm/protocol'

import { type LocalWorkspace, policyForOperation } from '../workspace/state'

import { commandHandlers } from './command/dispatch'
import { fileHandlers } from './file/dispatch'
import { gitHandlers } from './git/dispatch'
import type { OperationHandler } from './operation'

/** 领域路由表统一装配，类型检查保证所有 RPC 操作均有实现。 */
const handlers = { ...fileHandlers, ...gitHandlers, ...commandHandlers } satisfies Record<
  Operation,
  OperationHandler
>

export function operationHandler(operation: Operation): OperationHandler {
  if (!Object.hasOwn(handlers, operation)) throw Error('UNSUPPORTED_OPERATION')
  return handlers[operation]
}

export function operationApprovalContext(
  workspace: LocalWorkspace,
  operation: Operation,
  raw: unknown,
  settings = DEFAULT_SETTINGS,
) {
  return operationHandler(operation).approval(workspace, raw, settings)
}

export function operationRequiresApproval(workspace: LocalWorkspace, request: RpcRequest) {
  const handler = operationHandler(request.operation)
  return handler.requiresApproval
    ? handler.requiresApproval(workspace, request.payload)
    : policyForOperation(workspace, request.operation) === 'approval'
}

export function operationApprovalWaitMs(request: RpcRequest, timeoutMs: number, now: number) {
  const handler = operationHandler(request.operation)
  return handler.approvalWaitMs
    ? handler.approvalWaitMs(request, timeoutMs)
    : Math.min(timeoutMs, Math.max(0, request.deadlineAt - now - 1000))
}
