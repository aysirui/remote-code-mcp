import { type ApprovalEvent, DEFAULT_NOTIFICATION_SETTINGS, type RpcRequest } from '@rcm/protocol'

import { NotificationLaunch } from '../src/notifications/notification-launch'
import { NotificationService } from '../src/notifications/notification-service'
import { decodeAction, supportsNotifierNode } from '../src/notifications/providers/node-notifier'
import type {
  NativeMessage,
  NativeProvider,
  NotificationAction,
} from '../src/notifications/providers/types'
import { WriteApprovalQueue } from '../src/requests/write-approvals'
import type { Config, LocalWorkspace } from '../src/workspace/state'

function fixture() {
  const config: Config = {
    version: 2,
    name: 'desktop',
    activeServerId: 'server',
    workspaces: [],
    servers: [
      {
        id: 'server',
        name: 'server',
        gateway: 'http://localhost:3000',
        paused: false,
        workspaces: [],
      },
    ],
    notifications: { ...DEFAULT_NOTIFICATION_SETTINGS, enabled: true, quickApproval: true },
  }
  const callbacks = new Map<string, (action?: NotificationAction, failed?: boolean) => void>()
  const sent: NativeMessage[] = []
  const remove = jest.fn()
  const open = jest.fn()
  const changed = jest.fn()
  let available = true
  const provider: NativeProvider = {
    supported: true,
    available: () => available,
    notify: (message, callback) => {
      sent.push(message)
      callbacks.set(message.id, callback)
    },
    remove,
    dispose: jest.fn(),
  }
  const queue = new WriteApprovalQueue(() => service.reconcile())
  const service = new NotificationService(config, queue, changed, open, provider)
  const workspace: LocalWorkspace = {
    id: 'workspace',
    name: 'demo',
    root: '/tmp/demo',
    enabled: true,
    policies: {
      fileRead: 'approval',
      fileWrite: 'approval',
      gitRead: 'approval',
      gitWrite: 'approval',
      command: 'approval',
    },
  }
  const request = (operation: RpcRequest['operation'], payload: unknown = {}) =>
    ({
      kind: 'request',
      version: 2,
      id: 'rpc',
      workspaceId: workspace.id,
      operation,
      payload,
      deadlineAt: Date.now() + 60000,
      notifyApproval: true,
    }) as RpcRequest
  return {
    config,
    sent,
    queue,
    service,
    workspace,
    request,
    callbacks,
    remove,
    open,
    changed,
    setUnavailable: () => {
      available = false
    },
  }
}

test('原生快捷批准与 Bot 共用审批生命周期，并发决定仅接受一次', async () => {
  const f = fixture()
  const events: ApprovalEvent[] = []
  const result = f.queue.request(f.request('git.status'), f.workspace, (event) =>
    events.push(event),
  )
  const id = f.queue.list()[0].id
  expect(f.sent[0].actions).toContain('批准')
  f.service.reconcile()
  expect(f.sent).toHaveLength(1)
  f.callbacks.get(id)?.('批准')
  await expect(result).resolves.toMatchObject({ approved: true })
  expect(f.queue.answerRemote('rpc', id, false)).toBe(false)
  expect(events.at(-1)).toMatchObject({ kind: 'approval-closed', status: 'approved' })
  expect(f.remove).toHaveBeenCalledWith(id)
  f.service.dispose()
})

test('复杂文件写入只允许拒绝或查看，通知关闭不等于拒绝', async () => {
  const f = fixture()
  const result = f.queue.request(
    f.request('file.write', { path: 'README.md', content: 'secret' }),
    f.workspace,
  )
  const id = f.queue.list()[0].id
  expect(f.sent[0].actions).toEqual(['拒绝', '查看详情'])
  expect(f.sent[0].body).not.toContain('secret')
  f.callbacks.get(id)?.('批准')
  f.callbacks.get(id)?.()
  expect(f.queue.list()).toHaveLength(1)
  f.callbacks.get(id)?.('查看详情')
  expect(f.open).toHaveBeenCalledTimes(1)
  f.callbacks.get(id)?.('拒绝')
  await expect(result).resolves.toMatchObject({ approved: false })
  f.service.dispose()
})

test('Bot 已处理、快捷审批关闭或设备策略停用后，旧通知不能批准', async () => {
  const f = fixture()
  const first = f.queue.request(f.request('git.status'), f.workspace)
  const firstId = f.queue.list()[0].id
  f.queue.answer(firstId, false)
  f.callbacks.get(firstId)?.('批准')
  await expect(first).resolves.toMatchObject({ approved: false })
  const second = f.queue.request(f.request('git.status'), f.workspace)
  const secondId = f.queue.list()[0].id
  f.config.notifications!.quickApproval = false
  f.callbacks.get(secondId)?.('批准')
  expect(f.queue.list()).toHaveLength(1)
  f.config.servers[0].notificationsEnabled = false
  f.service.reconcile()
  f.callbacks.get(secondId)?.('批准')
  expect(f.queue.list()).toHaveLength(1)
  f.queue.cancelAll()
  await expect(second).resolves.toMatchObject({ approved: false })
  f.service.dispose()
})

test('原生能力不可用时保留浏览器降级，不影响审批队列', async () => {
  const f = fixture()
  f.setUnavailable()
  const result = f.queue.request(f.request('git.status'), f.workspace)
  expect(f.service.browserFallback()).toBe(true)
  expect(f.sent).toHaveLength(0)
  f.queue.answer(f.queue.list()[0].id, true)
  await expect(result).resolves.toMatchObject({ approved: true })
  f.service.dispose()
})

test('平台回调仅识别实际提供的操作按钮', () => {
  expect(decodeAction('win32', '批准', undefined, ['批准'])).toBe('批准')
  expect(decodeAction('win32', 'dismissed', undefined, ['批准'])).toBeUndefined()
  expect(
    decodeAction(
      'darwin',
      undefined,
      { activationType: 'actionClicked', activationValue: '拒绝' },
      ['拒绝'],
    ),
  ).toBe('拒绝')
  expect(
    decodeAction('darwin', undefined, { activationType: 'replied', activationValue: '批准' }, [
      '批准',
    ]),
  ).toBeUndefined()
  expect(supportsNotifierNode('24.12.0')).toBe(false)
  expect(supportsNotifierNode('24.15.0')).toBe(true)
  expect(supportsNotifierNode('22.22.2')).toBe(true)
})

test('通知打开详情凭据一次有效且会过期', () => {
  jest.useFakeTimers()
  try {
    const launch = new NotificationLaunch()
    const ticket = launch.issue()!
    expect(launch.consume(ticket)).toBe(true)
    expect(launch.consume(ticket)).toBe(false)
    const expired = launch.issue()!
    jest.advanceTimersByTime(30001)
    expect(launch.consume(expired)).toBe(false)
  } finally {
    jest.useRealTimers()
  }
})
