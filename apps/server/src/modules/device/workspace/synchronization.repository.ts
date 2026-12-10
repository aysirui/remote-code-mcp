import { Injectable } from '@nestjs/common'

import { and, eq } from 'drizzle-orm'
import type { z } from 'zod'

import type { HelloSchema } from '@rcm/protocol'

import { DatabaseService } from '../../../infrastructure/database/database.service'
import * as S from '../../../infrastructure/database/schema'

import { StaleDeviceConnectionError } from './errors'

@Injectable()
export class WorkspaceSynchronizationRepository {
  constructor(private readonly database: DatabaseService) {}

  async device(deviceId: string) {
    return (
      await this.database.db.select().from(S.devices).where(eq(S.devices.id, deviceId)).limit(1)
    )[0]
  }
  async owner(userId: string) {
    return (
      await this.database.db
        .select({ status: S.users.status })
        .from(S.users)
        .where(eq(S.users.id, userId))
        .limit(1)
    )[0]
  }
  /** 行锁内复查连接有效性，提交前失效必须整体回滚。 */
  async synchronize(
    deviceId: string,
    userId: string,
    h: z.infer<typeof HelloSchema>,
    isCurrent: () => boolean,
  ) {
    const revokedIds = await this.database.db.transaction(async (tx) => {
      // 统一按用户 -> 设备 -> 工作区获取锁，避免与管理员禁用用户形成锁循环。
      const users = await tx
        .select({ status: S.users.status })
        .from(S.users)
        .where(eq(S.users.id, userId))
        .limit(1)
        .for('update')
      if (!users[0] || users[0].status !== 'active' || !isCurrent()) return null
      const devices = await tx
        .select({ id: S.devices.id, status: S.devices.status })
        .from(S.devices)
        .where(and(eq(S.devices.id, deviceId), eq(S.devices.userId, userId)))
        .limit(1)
        .for('update')
      // 等待设备锁期间可能发生连接替换或设备撤销，必须再次检查。
      if (!devices[0] || devices[0].status !== 'active' || !isCurrent()) return null
      // 设备状态在取得行锁后再次确认；元数据更新与工作区同步共同提交。
      await tx
        .update(S.devices)
        .set({ runtimeVersion: h.runtimeVersion, lastSeenAt: new Date() })
        .where(and(eq(S.devices.id, deviceId), eq(S.devices.status, 'active')))
      const ids = new Set(h.workspaces.map((x) => x.id))
      const existing = await tx
        .select()
        .from(S.workspaces)
        .where(eq(S.workspaces.deviceId, deviceId))
        .for('update')
      for (const w of existing) {
        if (!ids.has(w.id))
          await tx
            .delete(S.workspaces)
            .where(and(eq(S.workspaces.id, w.id), eq(S.workspaces.deviceId, deviceId)))
      }
      // Server 已撤销的授权属于持久拒绝列表，不能被 Runtime 的旧 hello 快照覆盖。
      const revocations = await tx
        .select({ id: S.workspaceRevocations.id })
        .from(S.workspaceRevocations)
        .where(eq(S.workspaceRevocations.deviceId, deviceId))
      const revokedIds = new Set(revocations.map((item) => item.id))
      for (const w of h.workspaces) {
        if (revokedIds.has(w.id)) continue
        const old = existing.find((x) => x.id === w.id)
        if (old) {
          await tx
            .update(S.workspaces)
            .set({
              name: w.name,

              localEnabled: w.enabled,
              localFileReadPolicy: w.policies.fileRead,
              localFileWritePolicy: w.policies.fileWrite,
              localGitReadPolicy: w.policies.gitRead,
              localGitWritePolicy: w.policies.gitWrite,
              localCommandPolicy: w.policies.command,
            })
            .where(and(eq(S.workspaces.id, w.id), eq(S.workspaces.deviceId, deviceId)))
        } else {
          await tx.insert(S.workspaces).values({
            id: w.id,
            deviceId,
            userId: userId,
            name: w.name,

            localEnabled: w.enabled,
            localFileReadPolicy: w.policies.fileRead,
            localFileWritePolicy: w.policies.fileWrite,
            localGitReadPolicy: w.policies.gitRead,
            localGitWritePolicy: w.policies.gitWrite,
            localCommandPolicy: w.policies.command,
          })
        }
      }
      // 同步期间连接可能被替换；提交前最后检查，失败则抛错让事务整体回滚。
      if (!isCurrent()) throw new StaleDeviceConnectionError()
      return revokedIds
    })
    return revokedIds
  }
}
