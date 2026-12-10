import { Injectable } from '@nestjs/common'

import { count, desc, eq } from 'drizzle-orm'

import { DatabaseService } from '../../../infrastructure/database/database.service'
import * as S from '../../../infrastructure/database/schema'

@Injectable()
export class OperationAuditRepository {
  constructor(private readonly database: DatabaseService) {}

  async create(input: typeof S.operationLogs.$inferInsert) {
    await this.database.db.insert(S.operationLogs).values(input)
  }
  /** 读取当前用户操作日志；未传分页时保留原有数组响应。 */
  async list(userId: string, paging?: { page: number; pageSize: number; offset: number }) {
    const filter = eq(S.operationLogs.userId, userId)
    const query = this.database.db
      .select()
      .from(S.operationLogs)
      .where(filter)
      .orderBy(desc(S.operationLogs.createdAt), desc(S.operationLogs.id))
    if (!paging) return query.limit(100)
    const [items, totals] = await Promise.all([
      query.limit(paging.pageSize).offset(paging.offset),
      this.database.db.select({ total: count() }).from(S.operationLogs).where(filter),
    ])
    return {
      items,
      total: Number(totals[0].total),
      page: paging.page,
      pageSize: paging.pageSize,
    }
  }
}
