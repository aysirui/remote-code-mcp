import { Injectable } from '@nestjs/common'

import { and, eq, gt } from 'drizzle-orm'

import { DatabaseService } from '../../infrastructure/database/database.service'
import * as S from '../../infrastructure/database/schema'

@Injectable()
export class ActivationRepository {
  constructor(private readonly database: DatabaseService) {}

  async issue(userId: string, tokenHash: string) {
    return this.database.db.transaction(async (tx) => {
      const [user] = await tx.select().from(S.users).where(eq(S.users.id, userId)).for('update')
      if (!user || user.status !== 'active' || user.emailVerified)
        return { status: 'invalid' as const }
      const [previous] = await tx
        .select()
        .from(S.emailActivations)
        .where(eq(S.emailActivations.userId, userId))
      const now = new Date()
      if (previous) {
        const retryAfter = Math.ceil((previous.sentAt.getTime() + 60000 - now.getTime()) / 1000)
        if (retryAfter > 0) return { status: 'cooldown' as const, retryAfter }
      }
      const values = {
        tokenHash,
        expiresAt: new Date(now.getTime() + 86400000),
        sentAt: now,
      }
      await tx
        .insert(S.emailActivations)
        .values({ userId, ...values })
        .onDuplicateKeyUpdate({ set: values })
      return { status: 'created' as const }
    })
  }
  async candidate(digest: string) {
    const [row] = await this.database.db
      .select()
      .from(S.emailActivations)
      .where(eq(S.emailActivations.tokenHash, digest))
      .limit(1)
    return row
  }
  async consume(candidate: { userId: string }, digest: string) {
    return this.database.db.transaction(async (tx) => {
      // 与重发统一按用户加锁，防止旧链接在重发后被并发消费。
      const [user] = await tx
        .select()
        .from(S.users)
        .where(eq(S.users.id, candidate.userId))
        .for('update')
      const [activation] = await tx
        .select()
        .from(S.emailActivations)
        .where(
          and(
            eq(S.emailActivations.userId, candidate.userId),
            eq(S.emailActivations.tokenHash, digest),
            gt(S.emailActivations.expiresAt, new Date()),
          ),
        )
      if (!user || !activation || user.emailVerified) return false
      await tx.update(S.users).set({ emailVerified: true }).where(eq(S.users.id, user.id))
      await tx.delete(S.emailActivations).where(eq(S.emailActivations.userId, user.id))
      return true
    })
  }
}
