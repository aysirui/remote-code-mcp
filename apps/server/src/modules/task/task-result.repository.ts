import { Injectable } from '@nestjs/common'

import { and, eq, inArray } from 'drizzle-orm'

import { DatabaseService } from '../../infrastructure/database/database.service'
import { devices, workspaces } from '../../infrastructure/database/schema'

@Injectable()
export class TaskResultRepository {
  constructor(private readonly database: DatabaseService) {}

  async workspaces(userId: string, ids: string[]) {
    return this.database.db
      .select({
        id: workspaces.id,
        name: workspaces.name,
        device: devices.name,
        deviceId: devices.id,
      })
      .from(workspaces)
      .innerJoin(
        devices,
        and(
          eq(workspaces.deviceId, devices.id),
          eq(devices.userId, userId),
          eq(devices.status, 'active'),
        ),
      )
      .where(
        and(
          eq(workspaces.userId, userId),
          eq(workspaces.localEnabled, true),
          inArray(workspaces.id, ids),
        ),
      )
  }
}
