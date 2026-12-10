import { Injectable } from '@nestjs/common'

import { eq } from 'drizzle-orm'

import { DatabaseService } from '../../../infrastructure/database/database.service'
import * as S from '../../../infrastructure/database/schema'

/** 设备与工作区清单的数据访问层；查询始终限定所属账号，在线状态由业务服务补充。 */
@Injectable()
export class DeviceQueryRepository {
  constructor(private readonly database: DatabaseService) {}

  listDevices(userId: string) {
    return this.database.db.select().from(S.devices).where(eq(S.devices.userId, userId))
  }
  listWorkspaces(userId: string) {
    return this.database.db.select().from(S.workspaces).where(eq(S.workspaces.userId, userId))
  }
}
