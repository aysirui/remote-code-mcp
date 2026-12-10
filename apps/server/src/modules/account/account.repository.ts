import { Injectable } from '@nestjs/common'

import { and, eq, isNull } from 'drizzle-orm'

import type { RuntimeSettings } from '@rcm/protocol'

import { DatabaseService } from '../../infrastructure/database/database.service'
import * as S from '../../infrastructure/database/schema'

/** Account 数据访问层：所有查询必须以当前认证用户 ID 为过滤条件。 */
@Injectable()
export class AccountRepository {
  constructor(private readonly database: DatabaseService) {}

  /** 查询当前用户和指定工作区的运行配置。 */
  async settings(userId: string, workspaceId?: string) {
    const user = (
      await this.database.db
        .select({ settings: S.users.settings })
        .from(S.users)
        .where(eq(S.users.id, userId))
    )[0]
    const workspace = workspaceId
      ? (
          await this.database.db
            .select({ settings: S.workspaces.settings })
            .from(S.workspaces)
            .where(and(eq(S.workspaces.id, workspaceId), eq(S.workspaces.userId, userId)))
        )[0]
      : undefined
    if (!user || (workspaceId && !workspace)) return undefined
    return { user: user.settings, workspace: workspace?.settings }
  }

  /** 替换当前账号或其工作区的覆盖项，空对象恢复继承。 */
  async saveSettings(userId: string, settings: Partial<RuntimeSettings>, workspaceId?: string) {
    if (workspaceId) {
      await this.database.db
        .update(S.workspaces)
        .set({ settings })
        .where(and(eq(S.workspaces.id, workspaceId), eq(S.workspaces.userId, userId)))
    } else {
      await this.database.db.update(S.users).set({ settings }).where(eq(S.users.id, userId))
    }
  }

  /** 按用户 ID 查询设备，不允许跨用户枚举。 */
  async devices(userId: string) {
    return this.database.db.select().from(S.devices).where(eq(S.devices.userId, userId))
  }

  /** 仅查询同步的工作区权限元数据，不读取 Runtime 私有绝对路径。 */
  async workspaces(userId: string) {
    return this.database.db.select().from(S.workspaces).where(eq(S.workspaces.userId, userId))
  }
  /** 持久撤销当前用户的工作区授权，墓碑与删除在同一事务提交。 */
  async revokeWorkspace(userId: string, workspaceId: string) {
    // 设备定位放在事务外，避免 MySQL REPEATABLE READ 提前创建一致性快照。
    // 事务内部首先锁设备，再用当前读重新校验工作区归属。
    const candidates = await this.database.db
      .select({ deviceId: S.workspaces.deviceId })
      .from(S.workspaces)
      .where(and(eq(S.workspaces.id, workspaceId), eq(S.workspaces.userId, userId)))
      .limit(1)
    if (!candidates[0]) return false
    return this.database.db.transaction(async (tx) => {
      // 用户 -> 设备 -> 工作区的锁顺序与 hello、账号禁用保持一致。
      const users = await tx
        .select({ id: S.users.id })
        .from(S.users)
        .where(eq(S.users.id, userId))
        .limit(1)
        .for('update')
      if (!users[0]) return false
      const devices = await tx
        .select({ id: S.devices.id })
        .from(S.devices)
        .where(and(eq(S.devices.id, candidates[0].deviceId), eq(S.devices.userId, userId)))
        .limit(1)
        .for('update')
      if (!devices[0]) return false
      const rows = await tx
        .select({ id: S.workspaces.id, deviceId: S.workspaces.deviceId })
        .from(S.workspaces)
        .where(and(eq(S.workspaces.id, workspaceId), eq(S.workspaces.userId, userId)))
        .limit(1)
        .for('update')
      const workspace = rows[0]
      if (!workspace || workspace.deviceId !== candidates[0].deviceId) return false
      await tx.insert(S.workspaceRevocations).values({
        id: workspace.id,
        deviceId: workspace.deviceId,
        userId,
      })
      await tx
        .delete(S.workspaces)
        .where(and(eq(S.workspaces.id, workspaceId), eq(S.workspaces.userId, userId)))
      return true
    })
  }

  /** 按用户和设备双重条件修改设备名称。 */
  async saveDeviceNotification(userId: string, deviceId: string, enabled: boolean) {
    await this.database.db
      .update(S.devices)
      .set({ notificationEnabled: enabled })
      .where(
        and(
          eq(S.devices.id, deviceId),
          eq(S.devices.userId, userId),
          eq(S.devices.status, 'active'),
        ),
      )
  }

  async renameDevice(userId: string, deviceId: string, name: string) {
    await this.database.db
      .update(S.devices)
      .set({ name })
      .where(and(eq(S.devices.id, deviceId), eq(S.devices.userId, userId)))
  }

  /** 只允许查找当前用户自己的设备。 */
  async ownedDevice(userId: string, deviceId: string) {
    return (
      await this.database.db
        .select()
        .from(S.devices)
        .where(and(eq(S.devices.id, deviceId), eq(S.devices.userId, userId)))
        .limit(1)
    )[0]
  }

  /** 事务内再次校验设备归属，原子撤销设备及其凭据，防止检查与写入之间的竞态。 */
  async revokeDevice(userId: string, deviceId: string) {
    return this.database.db.transaction(async (tx) => {
      // 与 hello 统一先锁用户再锁设备，避免并发禁用账号时出现反向等待。
      const users = await tx
        .select({ id: S.users.id })
        .from(S.users)
        .where(eq(S.users.id, userId))
        .limit(1)
        .for('update')
      if (!users[0]) return false
      const rows = await tx
        .select({ id: S.devices.id })
        .from(S.devices)
        .where(and(eq(S.devices.id, deviceId), eq(S.devices.userId, userId)))
        .limit(1)
        .for('update')
      if (!rows[0]) return false
      const revokedAt = new Date()
      await tx
        .update(S.deviceTokens)
        .set({ revokedAt })
        .where(eq(S.deviceTokens.deviceId, deviceId))
      await tx
        .update(S.devices)
        .set({ status: 'revoked' })
        .where(and(eq(S.devices.id, deviceId), eq(S.devices.userId, userId)))
      return true
    })
  }

  /** 仅返回未撤销的当前用户 OAuth 授权。 */
  async oauthGrants(userId: string) {
    return this.database.db
      .select({
        id: S.oauthGrants.id,
        clientId: S.oauthGrants.clientId,
        clientName: S.oauthClients.clientName,
        scope: S.oauthGrants.scope,
        createdAt: S.oauthGrants.createdAt,
        lastUsedAt: S.oauthGrants.lastUsedAt,
      })
      .from(S.oauthGrants)
      .leftJoin(S.oauthClients, eq(S.oauthGrants.clientId, S.oauthClients.clientId))
      .where(and(eq(S.oauthGrants.userId, userId), isNull(S.oauthGrants.revokedAt)))
  }

  /** 锁定当前用户授权并原子撤销 Grant、Access 与 Refresh，未找到时不写入。 */
  async revokeOauth(userId: string, clientId: string) {
    return this.database.db.transaction(async (tx) => {
      const grants = await tx
        .select({ id: S.oauthGrants.id })
        .from(S.oauthGrants)
        .where(and(eq(S.oauthGrants.userId, userId), eq(S.oauthGrants.clientId, clientId)))
        .limit(1)
        .for('update')
      const grant = grants[0]
      if (!grant) return false
      const revokedAt = new Date()
      await tx
        .update(S.oauthRefreshTokens)
        .set({ revokedAt })
        .where(eq(S.oauthRefreshTokens.grantId, grant.id))
      await tx
        .update(S.oauthTokens)
        .set({ revokedAt })
        .where(and(eq(S.oauthTokens.userId, userId), eq(S.oauthTokens.clientId, clientId)))
      await tx.update(S.oauthGrants).set({ revokedAt }).where(eq(S.oauthGrants.id, grant.id))
      return true
    })
  }
}
