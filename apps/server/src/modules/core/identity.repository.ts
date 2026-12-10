import { Injectable } from '@nestjs/common'

import { and, eq, gt } from 'drizzle-orm'

import { DatabaseService } from '../../infrastructure/database/database.service'
import * as S from '../../infrastructure/database/schema'

@Injectable()
export class IdentityRepository {
  constructor(private readonly database: DatabaseService) {}

  async session(id: string) {
    const [row] = await this.database.db
      .select()
      .from(S.sessions)
      .where(and(eq(S.sessions.id, id), gt(S.sessions.expiresAt, new Date())))
      .limit(1)
    return row
  }
  async userById(id: string) {
    const [row] = await this.database.db.select().from(S.users).where(eq(S.users.id, id)).limit(1)
    return row
  }
  async userByEmail(email: string) {
    const [row] = await this.database.db
      .select()
      .from(S.users)
      .where(eq(S.users.email, email))
      .limit(1)
    return row
  }
  async createUser(user: typeof S.users.$inferInsert) {
    await this.database.db.insert(S.users).values(user)
  }
  async createSession(session: typeof S.sessions.$inferInsert) {
    await this.database.db.insert(S.sessions).values(session)
  }
  async updatePassword(userId: string, passwordHash: string) {
    await this.database.db
      .update(S.users)
      .set({ passwordHash, passwordChangeRequired: false })
      .where(eq(S.users.id, userId))
    await this.database.db.delete(S.sessions).where(eq(S.sessions.userId, userId))
  }
  async deleteSession(id: string) {
    await this.database.db.delete(S.sessions).where(eq(S.sessions.id, id))
  }
}
