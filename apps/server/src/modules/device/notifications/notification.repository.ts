import { Injectable } from '@nestjs/common'

import { and, eq } from 'drizzle-orm'

import { DatabaseService } from '../../../infrastructure/database/database.service'
import { devices } from '../../../infrastructure/database/schema'

@Injectable()
export class DeviceNotificationRepository {
  constructor(private readonly database: DatabaseService) {}

  async preference(deviceId: string) {
    const [row] = await this.database.db
      .select({ enabled: devices.notificationEnabled })
      .from(devices)
      .where(and(eq(devices.id, deviceId), eq(devices.status, 'active')))
      .limit(1)
    return row
  }
}
