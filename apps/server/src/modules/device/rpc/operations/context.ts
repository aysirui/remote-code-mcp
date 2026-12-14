import type { Logger } from '@nestjs/common'

import type {
  CommandAudit,
  CommandExecutionInfo,
  GitExecutionInfo,
  RpcRequest,
  RuntimeSettings,
} from '@rcm/protocol'

import type { ApprovalRoute } from '../../../approval/routing/approval.service'
import type { BotResultService } from '../../../notification/channels/bot/result.service'
import type { ApprovalRecipient } from '../../../notification/channels/bot/types'
import type { DeviceRpcError } from '../errors'

export interface RpcContext {
  operationId: string
  operation: RpcRequest['operation']
  payload: unknown
  deviceName: string
  workspaceName: string
  recipients: ApprovalRecipient[]
  route?: ApprovalRoute
  status: 'success' | 'failed'
  errorCode?: string
  commandAudit?: CommandAudit
  commandExecution?: CommandExecutionInfo
  commandExitCode?: number | null
  gitExecution?: GitExecutionInfo
  gitFileCount?: number
  gitSkippedFileCount?: number
}

export interface RpcOperationHandler {
  validate?(context: RpcContext, settings: RuntimeSettings): void
  timeout?(settings: RuntimeSettings, operation: RpcRequest['operation']): number
  result?(context: RpcContext, result: unknown): unknown
  failure?(context: RpcContext, error: DeviceRpcError, authorized: boolean): DeviceRpcError
  completed?(context: RpcContext, channels: BotResultService, logger: Logger): void
}
