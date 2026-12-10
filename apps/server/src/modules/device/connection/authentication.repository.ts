import { Injectable } from '@nestjs/common'

import { eq } from 'drizzle-orm'

import { DatabaseService } from '../../../infrastructure/database/database.service'
import * as S from '../../../infrastructure/database/schema'

@Injectable()
export class DeviceAuthenticationRepository {
  constructor(private readonly database: DatabaseService) {}

  async credential(tokenHash: string) {
    return (
      await this.database.db
        .select()
        .from(S.deviceTokens)
        .where(eq(S.deviceTokens.tokenHash, tokenHash))
        .limit(1)
    )[0]
  }
  async device(id: string) {
    return (await this.database.db.select().from(S.devices).where(eq(S.devices.id, id)).limit(1))[0]
  }
  async owner(id: string) {
    return (await this.database.db.select().from(S.users).where(eq(S.users.id, id)).limit(1))[0]
  }
}
