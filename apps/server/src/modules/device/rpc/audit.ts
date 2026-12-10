import type { CommandAudit, RpcRequest } from '@rcm/protocol'

import type { OperationAuditService } from '../../audit/operation/operation.service'

/** 仅保存执行元数据与 Runtime 提供的脱敏命令审计，不记录工具参数或结果正文。 */
export async function recordDeviceOperation(
  audit: OperationAuditService,
  entry: {
    operationId: string
    userId: string
    deviceId?: string
    workspaceId: string
    clientId: string
    operation: RpcRequest['operation']
    status: 'success' | 'failed'
    durationMs: number
    errorCode?: string
    /** 命令进程退出码，用于操作审计及故障排查。 */
    exitCode?: number | null
    commandAudit?: CommandAudit
  },
): Promise<void> {
  const prefix = entry.operation.split('.')[0]
  const operationType = prefix === 'file' || prefix === 'git' ? prefix : 'command'
  await audit.record({
    operationId: entry.operationId,
    userId: entry.userId,
    deviceId: entry.deviceId,
    workspaceId: entry.workspaceId,
    clientId: entry.clientId,
    toolName: entry.operation.replace('.', '_'),
    operationType,
    status: entry.status,
    durationMs: entry.durationMs,
    errorCode: entry.errorCode,
    exitCode: entry.exitCode,
    commandAudit: entry.commandAudit,
  })
}
