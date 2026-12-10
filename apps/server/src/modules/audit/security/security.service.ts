import { Injectable } from '@nestjs/common'

import { uid } from '../../../common/security'

import { SecurityAuditRepository } from './security.repository'
import type { SecurityAuditInput } from './types'

/**
 * 业务用途：安全审计服务，为管理面敏感操作提供统一的事件记录和查询能力。
 *
 * 主要职责：记录账号、设备及授权变更等安全事件，并提供审计历史查询。
 * 职责边界：持久化由 SecurityAuditRepository 负责，不承担账号管理、授权决策或工具操作审计。
 * 安全约束：仅接收允许的审计字段；安全审计写入失败向调用方传播。
 */
@Injectable()
export class SecurityAuditService {
  constructor(private readonly repository: SecurityAuditRepository) {}
  /** 保持安全审计写入失败向调用者传播的既有语义。 */
  async record(input: SecurityAuditInput) {
    return this.repository.create({
      id: uid(),
      actorType: input.actorType,
      actorId: input.actorId,
      eventType: input.eventType,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      result: input.result,
    })
  }
  async list(paging?: { page: number; pageSize: number; offset: number }) {
    return this.repository.list(paging)
  }
}
