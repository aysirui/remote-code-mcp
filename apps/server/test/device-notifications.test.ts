import { WebSocket } from 'ws'

import type { DeviceNotificationState } from '@rcm/protocol'

import type { DatabaseService } from '../src/infrastructure/database/database.service'
import { DeviceNotificationRepository } from '../src/modules/device/notifications/notification.repository'
import { DeviceNotifications } from '../src/modules/device/notifications/notification.service'

const initial: DeviceNotificationState = {
  supported: true,
  available: true,
  enabled: true,
  localEnabled: true,
  quickApproval: false,
  profileEnabled: true,
}
function fixture() {
  const query = {
    from: () => query,
    where: () => query,
    limit: async () => [{ enabled: null as boolean | null }],
  }
  const store = {
    db: { select: () => query },
  } as unknown as DatabaseService
  const router = new DeviceNotifications(new DeviceNotificationRepository(store))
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

test('设备通知诊断保留本机环境及送达确认快照，旧版本仍兼容且断线不保留快照', async () => {
  const { router, socket } = fixture()
  const state: DeviceNotificationState = {
    ...initial,
    diagnostic: {
      code: 'AVAILABLE',
      platform: 'win32',
      arch: 'x64',
      nodeVersion: '24.15.0',
      nodeRange: '^24.15.0',
      componentReady: true,
      environment: {
        permission: 'allowed',
        permissionReason: 'Enabled',
        desktopSession: 'interactive',
        checkedAt: 1000,
      },
    },
    test: {
      id: '12345678-1234-4123-8123-123456789012',
      status: 'received',
      startedAt: 2000,
      expiresAt: 122000,
      completedAt: 3000,
    },
  }
  await router.hello('device', socket, state, () => true)
  expect(router.state('device')).toEqual(state)
  await router.hello(
    'device',
    socket,
    { ...state, test: { ...state.test!, status: 'invalidated' } },
    () => true,
  )
  expect(router.state('device')?.test?.status).toBe('invalidated')
  await router.hello('device', socket, initial, () => true)
  expect(router.state('device')).toEqual(initial)
  router.disconnect('device', socket)
  expect(router.state('device')).toBeUndefined()
})
