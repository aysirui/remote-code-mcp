import type { CommandAudit } from '@rcm/protocol'

export type OperationType = 'file' | 'git' | 'command'
export type OperationStatus = 'success' | 'failed'
export interface OperationAuditInput {
  operationId: string
  userId: string
  deviceId?: string
  workspaceId: string
  clientId: string
  toolName: string
  operationType: OperationType
  status: OperationStatus
  durationMs: number
  errorCode?: string
  /** 命令进程退出码，未知或异常终止时为空。 */
  exitCode?: number | null
  commandAudit?: CommandAudit
}
