import { Injectable, Logger } from '@nestjs/common'

import { commandAuditSummary, operationOutcome, rpcErrorCategory } from '@rcm/protocol'

import { uid } from '../../../common/security'
import type { operationLogs } from '../../../infrastructure/database/schema'

import { OperationAuditRepository } from './operation.repository'
import type { OperationAuditInput } from './types'

/**
 * 业务用途：工具操作审计服务，为 MCP 工具执行提供可追溯的操作记录。
 *
 * 主要职责：记录最小执行元数据，处理命令摘要脱敏、结果分类及当前账号的操作历史查询。
 * 职责边界：持久化由 OperationAuditRepository 负责，不参与 RPC 执行或安全事件审计。
 * 安全约束：仅保存允许的审计元数据；审计写入失败不得覆盖原执行结果。
 */
@Injectable()
export class OperationAuditService {
  constructor(private readonly repository: OperationAuditRepository) {}
  /** 只持久化显式允许的元数据；不传递未知字段或工具正文。 */
  async record(input: OperationAuditInput) {
    try {
      await this.repository.create({
        id: uid(),
        operationId: input.operationId,
        userId: input.userId,
        deviceId: input.deviceId,
        workspaceId: input.workspaceId,
        clientId: input.clientId,
        toolName: input.toolName,
        operationType: input.operationType,
        status: input.status,
        durationMs: Math.max(0, Math.trunc(input.durationMs)),
        errorCode: input.errorCode,
        exitCode: input.exitCode,
        commandSummary:
          input.toolName === 'command_run' && input.commandAudit
            ? commandAuditSummary(input.commandAudit)
            : undefined,
      })
    } catch (error) {
      // 操作已完成时，审计故障不得覆盖原执行结果。
      Logger.error(
        {
          event: 'audit.write_failed',
          requestId: input.operationId,
          errorType: error instanceof Error ? error.name : 'UnknownError',
        },
        'OperationAudit',
      )
    }
  }

  async list(userId: string, paging?: { page: number; pageSize: number; offset: number }) {
    const result = await this.repository.list(userId, paging)
    const present = (row: typeof operationLogs.$inferSelect) => ({
      ...row,
      outcome: operationOutcome(row.status === 'success' ? 'success' : 'failed', row.errorCode),
      errorCategory: row.status === 'failed' ? rpcErrorCategory(row.errorCode) : null,
    })
    return Array.isArray(result)
      ? result.map(present)
      : { ...result, items: result.items.map(present) }
  }
}
