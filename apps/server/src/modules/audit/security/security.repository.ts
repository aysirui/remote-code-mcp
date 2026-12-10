import { Injectable } from '@nestjs/common'

import { count, desc } from 'drizzle-orm'

import { DatabaseService } from '../../../infrastructure/database/database.service'
import * as S from '../../../infrastructure/database/schema'

@Injectable()
export class SecurityAuditRepository {
  constructor(private readonly database: DatabaseService) {}

  async create(input: typeof S.securityAudits.$inferInsert) {
    await this.database.db.insert(S.securityAudits).values(input)
  }
  /** 安全审计只查询结构化事件元数据，不读取工具参数和对话正文。 */
  async list(paging?: { page: number; pageSize: number; offset: number }) {
    const query = this.database.db
      .select()
      .from(S.securityAudits)
      .orderBy(desc(S.securityAudits.createdAt), desc(S.securityAudits.id))
    if (!paging) return query.limit(200)
    const [items, totals] = await Promise.all([
      query.limit(paging.pageSize).offset(paging.offset),
      this.database.db.select({ total: count() }).from(S.securityAudits),
    ])
    return { items, total: Number(totals[0].total), page: paging.page, pageSize: paging.pageSize }
  }
}
