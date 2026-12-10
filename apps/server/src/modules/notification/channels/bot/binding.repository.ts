import { randomUUID } from 'node:crypto'

import { Injectable } from '@nestjs/common'

import { and, eq, gt, isNull, ne } from 'drizzle-orm'

import { DatabaseService } from '../../../../infrastructure/database/database.service'
import {
  approvalChannelBindings as bindings,
  approvalChannelChallenges as challenges,
  users,
} from '../../../../infrastructure/database/schema'

import type { ApprovalChannel } from './types'

@Injectable()
export class BotBindingRepository {
  constructor(private readonly database: DatabaseService) {}

  async saveChallenge(row: typeof challenges.$inferInsert) {
    await this.database.db.insert(challenges).values(row).onDuplicateKeyUpdate({ set: row })
  }
  async claimChallenge(
    channel: ApprovalChannel,
    appId: string,
    codeHash: string,
    platformUserId: string,
    confirmationHash: string,
  ) {
    const [result] = await this.database.db
      .update(challenges)
      .set({ platformUserId, confirmationHash: confirmationHash })
      .where(
        and(
          eq(challenges.channel, channel),
          eq(challenges.appId, appId),
          eq(challenges.codeHash, codeHash),
          isNull(challenges.confirmationHash),
          gt(challenges.expiresAt, new Date()),
        ),
      )
    return result.affectedRows === 1
  }
  async confirm(userId: string, channel: ApprovalChannel, appId: string, confirmationHash: string) {
    return this.database.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(challenges)
        .where(
          and(
            eq(challenges.userId, userId),
            eq(challenges.channel, channel),
            eq(challenges.appId, appId),
            eq(challenges.confirmationHash, confirmationHash),
            gt(challenges.expiresAt, new Date()),
          ),
        )
        .for('update')
      if (!row?.platformUserId) return false
      await tx
        .delete(bindings)
        .where(
          and(
            eq(bindings.userId, userId),
            eq(bindings.channel, channel),
            ne(bindings.appId, appId),
          ),
        )
      await tx.insert(bindings).values({
        userId,
        channel,
        appId,
        platformUserId: row.platformUserId,
        revision: randomUUID(),
      })
      await tx
        .delete(challenges)
        .where(and(eq(challenges.userId, userId), eq(challenges.channel, channel)))
      return true
    })
  }
  async unbind(userId: string, channel: ApprovalChannel) {
    await this.database.db.transaction(async (tx) => {
      await tx
        .delete(challenges)
        .where(and(eq(challenges.userId, userId), eq(challenges.channel, channel)))
      await tx
        .delete(bindings)
        .where(and(eq(bindings.userId, userId), eq(bindings.channel, channel)))
    })
  }
  async setEnabled(userId: string, channel: ApprovalChannel, appId: string, enabled: boolean) {
    const [result] = await this.database.db
      .update(bindings)
      .set({ enabled, revision: randomUUID() })
      .where(
        and(eq(bindings.userId, userId), eq(bindings.channel, channel), eq(bindings.appId, appId)),
      )
    return result.affectedRows
  }
  async activeBindings(userId: string) {
    const rows = await this.database.db
      .select({ binding: bindings })
      .from(bindings)
      .innerJoin(users, and(eq(users.id, bindings.userId), eq(users.status, 'active')))
      .where(eq(bindings.userId, userId))
    return rows.map(({ binding }) => binding)
  }
}
