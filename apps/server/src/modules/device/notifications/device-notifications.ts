import { randomUUID } from 'node:crypto'

import { and, eq } from 'drizzle-orm'
import { WebSocket } from 'ws'

import {
  type DeviceNotificationState,
  DeviceNotificationStateSchema,
  NotificationPreferenceAckSchema,
  TaskNotificationAckSchema,
} from '@rcm/protocol'

import { devices } from '../../../infrastructure/database/schema'
import type { Store } from '../../../infrastructure/database/store'

type Connection = { socket: WebSocket; state: DeviceNotificationState; desired?: boolean }
type Pending = {
  socket: WebSocket
  kind: 'preference' | 'task'
  finish: (accepted: boolean | undefined) => void
}

/** 设备通知仅通过已认证连接传输；ACK 绑定原连接，断开后所有旧请求失效。 */
export class DeviceNotifications {
  private readonly connections = new Map<string, Connection>()
  private readonly pending = new Map<string, Pending>()
  private readonly preferences = new Map<string, Promise<unknown>>()

  constructor(private readonly store: Store) {}

  state(deviceId: string) {
    return this.connections.get(deviceId)?.state
  }

  disconnect(deviceId: string, socket: WebSocket) {
    if (this.connections.get(deviceId)?.socket === socket) this.connections.delete(deviceId)
    for (const pending of this.pending.values())
      if (pending.socket === socket) pending.finish(undefined)
  }

  async hello(deviceId: string, socket: WebSocket, raw: unknown, current: () => boolean) {
    const parsed = DeviceNotificationStateSchema.safeParse(raw)
    if (!parsed.success || !current()) return
    const existing = this.connections.get(deviceId)
    const connection = existing?.socket === socket ? existing : { socket, state: parsed.data }
    connection.state = parsed.data
    this.connections.set(deviceId, connection)
    const row = await this.store.one(
      this.store.db
        .select({ enabled: devices.notificationEnabled })
        .from(devices)
        .where(and(eq(devices.id, deviceId), eq(devices.status, 'active')))
        .limit(1),
    )
    if (!row || !current() || this.connections.get(deviceId) !== connection) return
    if (row.enabled != null) {
      connection.desired = row.enabled
      if (connection.state.profileEnabled !== row.enabled && !this.preferences.has(deviceId)) {
        // 不阻塞 hello 队列，ACK 在独立消息分支中处理。
        void this.apply(deviceId, connection, row.enabled).catch(() => {})
      }
    }
  }

  accept(deviceId: string, socket: WebSocket, raw: unknown) {
    const preference = NotificationPreferenceAckSchema.safeParse(raw)
    const task = TaskNotificationAckSchema.safeParse(raw)
    if (!preference.success && !task.success) return
    const id = preference.success ? preference.data.id : task.success ? task.data.id : ''
    const pending = this.pending.get(id)
    if (!pending || pending.socket !== socket) return
    if (preference.success && pending.kind === 'preference') {
      const connection = this.connections.get(deviceId)
      if (connection?.socket !== socket) return
      connection.state = preference.data.state
      pending.finish(preference.data.applied)
    } else if (task.success && pending.kind === 'task') pending.finish(task.data.accepted)
  }

  private send(socket: WebSocket, kind: Pending['kind'], id: string, payload: object) {
    if (socket.readyState !== WebSocket.OPEN || this.pending.size >= 1000 || this.pending.has(id))
      return Promise.resolve(undefined)
    return new Promise<boolean | undefined>((resolve) => {
      const finish = (accepted: boolean | undefined) => {
        clearTimeout(timer)
        this.pending.delete(id)
        resolve(accepted)
      }
      const timer = setTimeout(() => finish(undefined), 5000)
      this.pending.set(id, { socket, kind, finish })
      try {
        socket.send(JSON.stringify(payload), (error) => {
          if (error) finish(undefined)
        })
      } catch {
        finish(undefined)
      }
    })
  }

  private apply(deviceId: string, connection: Connection, enabled: boolean) {
    const previous = this.preferences.get(deviceId) ?? Promise.resolve()
    const operation = previous
      .catch(() => {})
      .then(async () => {
        if (this.connections.get(deviceId) !== connection || connection.desired !== enabled) return
        const id = randomUUID()
        await this.send(connection.socket, 'preference', id, {
          kind: 'notification-preference',
          id,
          enabled,
        })
      })
    this.preferences.set(deviceId, operation)
    return operation.finally(() => {
      if (this.preferences.get(deviceId) === operation) this.preferences.delete(deviceId)
    })
  }

  async configure(deviceId: string, enabled: boolean) {
    const connection = this.connections.get(deviceId)
    if (connection) {
      connection.desired = enabled
      await this.apply(deviceId, connection, enabled)
    }
  }

  /** 任务报告使用设备 ACK；accepted 只代表 Runtime 接受通知，不代表用户看到。 */
  async task(deviceId: string, title: string, body: string) {
    const connection = this.connections.get(deviceId)
    if (!connection?.state.enabled || !connection.state.available) return undefined
    const id = randomUUID()
    const accepted = await this.send(connection.socket, 'task', id, {
      kind: 'task-notification',
      id,
      title,
      body,
      expiresAt: Date.now() + 60000,
    })
    return {
      channel: 'runtime:' + deviceId,
      status:
        accepted === true
          ? ('sent' as const)
          : accepted === false
            ? ('failed' as const)
            : ('unknown' as const),
      ...(accepted === true
        ? {}
        : { errorCode: accepted === false ? 'NOTIFICATION_DISABLED' : 'DELIVERY_UNCONFIRMED' }),
    }
  }
}
