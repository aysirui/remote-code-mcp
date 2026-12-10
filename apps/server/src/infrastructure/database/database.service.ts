import { Injectable, type OnApplicationShutdown } from '@nestjs/common'

import { drizzle } from 'drizzle-orm/mysql2'

import { env } from '../../config/env'

import { createDatabasePool } from './pool'

/**
 * 业务用途：数据库基础设施服务，为 Server 提供统一的数据库访问能力。
 *
 * 主要职责：创建并维护 MySQL 连接池、Drizzle ORM 实例，在应用关闭时释放连接。
 * 职责边界：只负责连接与生命周期管理，不实现业务查询、事务编排或审计。
 * 安全约束：数据库配置由统一环境配置管理，业务层通过所属 Repository 访问数据库。
 */
@Injectable()
export class DatabaseService implements OnApplicationShutdown {
  readonly pool = createDatabasePool(env.databaseUrl)
  readonly db = drizzle(this.pool)

  async onApplicationShutdown() {
    await this.pool.end()
  }
}
