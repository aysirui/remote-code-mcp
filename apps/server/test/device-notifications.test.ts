import { WebSocket } from 'ws'

import type { DeviceNotificationState } from '@rcm/protocol'

import type { Store } from '../src/infrastructure/database/store'
import { DeviceNotifications } from '../src/modules/device/notifications/device-notifications'

const initial: DeviceNotificationState = {
  supported: true,
  available: true,
  enabled: true,
  localEnabled: true,
  quickApproval: false,
  profileEnabled: true,
}
function fixture() {
  const query = { from: () => query, where: () => query, limit: () => query }
  const store = {
    db: { select: () => query },
    one: jest.fn(async () => ({ enabled: null as boolean | null })),
  } as unknown as Store
  const router = new DeviceNotifications(store)
  const sent: Array<Record<string, unknown>> = []
  const socket = {
    readyState: WebSocket.OPEN,
    send: (raw: string, callback: (error?: Error) => void) => {
      sent.push(JSON.parse(raw) as Record<string, unknown>)
      callback()
    },
  } as unknown as WebSocket
  return { router, socket, sent }
}
test('仅已认证且声明能力的当前连接接受设备通知，任务 ACK 绑定原连接', async () => {
  const { router, socket, sent } = fixture()
  await expect(router.task('device', 'RCM', '任务完成')).resolves.toBeUndefined()
  await router.hello('device', socket, initial, () => true)
  const result = router.task('device', 'RCM', '任务完成')
  expect(sent[0]).toMatchObject({ kind: 'task-notification' })
  const ack = { kind: 'task-notification-ack', id: sent[0].id, accepted: true }
  router.accept('device', {} as WebSocket, ack)
  router.accept('device', socket, ack)
  await expect(result).resolves.toMatchObject({ channel: 'runtime:device', status: 'sent' })
  router.disconnect('device', socket)
  await expect(router.task('device', 'RCM', '任务完成')).resolves.toBeUndefined()
})
test('配置仅以原连接确认状态为准，断线使等待中的通知失效', async () => {
  const { router, socket, sent } = fixture()
  await router.hello('device', socket, initial, () => true)
  const update = router.configure('device', false)
  await Promise.resolve()
  await Promise.resolve()
  expect(sent[0]).toMatchObject({ kind: 'notification-preference', enabled: false })
  expect(router.state('device')?.enabled).toBe(true)
  router.accept('device', socket, {
    kind: 'notification-preference-ack',
    id: sent[0].id,
    applied: true,
    state: { ...initial, enabled: false, profileEnabled: false },
  })
  await update
  expect(router.state('device')?.enabled).toBe(false)
  await expect(router.task('device', 'RCM', '任务完成')).resolves.toBeUndefined()
  router.disconnect('device', socket)
  expect(router.state('device')).toBeUndefined()
})
