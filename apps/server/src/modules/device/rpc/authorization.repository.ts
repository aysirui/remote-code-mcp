import { Injectable } from '@nestjs/common'

import { and, eq } from 'drizzle-orm'

import { DatabaseService } from '../../../infrastructure/database/database.service'
import * as S from '../../../infrastructure/database/schema'

@Injectable()
export class RpcAuthorizationRepository {
  constructor(private readonly database: DatabaseService) {}

  async workspace(userId: string, workspaceId: string) {
    return (
      await this.database.db
        .select()
        .from(S.workspaces)
        .where(
          and(
            eq(S.workspaces.id, workspaceId),
            eq(S.workspaces.userId, userId),
            eq(S.workspaces.localEnabled, true),
          ),
        )
        .limit(1)
    )[0]
  }
  async device(userId: string, deviceId: string) {
    return (
      await this.database.db
        .select()
        .from(S.devices)
        .where(and(eq(S.devices.id, deviceId), eq(S.devices.userId, userId)))
        .limit(1)
    )[0]
  }
  async userSettings(userId: string) {
    return (
      await this.database.db
        .select({ settings: S.users.settings })
        .from(S.users)
        .where(eq(S.users.id, userId))
        .limit(1)
    )[0]
  }
}
