import sharp from 'sharp'

import {
  type ApprovalEvent,
  DEFAULT_NOTIFICATION_SETTINGS,
  NotificationSettingsSchema,
  type RpcRequest,
} from '@rcm/protocol'

import { approvalContent, eventContent } from '../src/notifications/notification-content'
import { NotificationLaunch } from '../src/notifications/notification-launch'
import { approvalMessage } from '../src/notifications/notification-policy'
import { NotificationService } from '../src/notifications/notification-service'
import {
  notificationAppId,
  notificationLogo,
  pngIcon,
  roundedPngIcon,
} from '../src/notifications/providers/branding'
import {
  decodeAction,
  NodeNotifierProvider,
  notificationNodeRange,
  supportsNotifierNode,
} from '../src/notifications/providers/node-notifier'
import type {
  NativeMessage,
  NativeProvider,
  NotificationAction,
} from '../src/notifications/providers/types'
import { windowsNotificationOptions } from '../src/notifications/providers/windows'
import { type WriteApprovalInfo, WriteApprovalQueue } from '../src/requests/write-approvals'
import type { Config, LocalWorkspace } from '../src/workspace/state'

function fixture(nativeProvider?: NativeProvider) {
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
    notifications: {
      ...DEFAULT_NOTIFICATION_SETTINGS,
      enabled: true,
      quickApproval: true,
      showApprovalDetails: true,
    },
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
    diagnostic: () => ({
      code: available ? 'AVAILABLE' : 'NOTIFICATION_SEND_FAILED',
      platform: 'win32',
      arch: 'x64',
      nodeVersion: '24.15.0',
      nodeRange: notificationNodeRange,
    }),
    ensureReady: async () => {
      available = true
    },
    notify: (message, callback) => {
      sent.push(message)
      callbacks.set(message.id, callback)
    },
    remove,
    dispose: jest.fn(),
  }
  const queue = new WriteApprovalQueue(() => service.reconcile())
  const service = new NotificationService(config, queue, changed, open, nativeProvider ?? provider)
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

test('通知版本范围独立于 Runtime，拒绝不在范围内的版本及预发布版本', () => {
  for (const version of ['22.22.1', '23.0.0', '24.14.99', '25.0.0', '26.0.0-rc.1'])
    expect(supportsNotifierNode(version)).toBe(false)
  for (const version of ['22.22.2', '24.15.0', '24.16.0', '26.0.0'])
    expect(supportsNotifierNode(version)).toBe(true)
})

test('不可用平台及 Node 版本不加载通知组件', async () => {
  const loader = jest.fn(async () => () => ({ notify: jest.fn() }))
  const linux = new NodeNotifierProvider('linux', '24.15.0', loader)
  const old = new NodeNotifierProvider('win32', '24.12.0', loader)
  await Promise.all([linux.ensureReady(), old.ensureReady()])
  expect(linux.diagnostic().code).toBe('UNSUPPORTED_PLATFORM')
  expect(old.diagnostic().code).toBe('UNSUPPORTED_NODE_VERSION')
  expect(loader).not.toHaveBeenCalled()
})

test('组件加载、初始化和发送失败可区分且重新检测可恢复', async () => {
  const notify = jest.fn((_options, callback: (error: unknown, response: unknown) => void) =>
    callback(Error('failed'), undefined),
  )
  const loader = jest
    .fn<Promise<() => { notify: typeof notify }>, []>()
    .mockRejectedValueOnce(Error('load'))
    .mockResolvedValueOnce(() => {
      throw Error('init')
    })
    .mockResolvedValue(() => ({ notify }))
  const provider = new NodeNotifierProvider('win32', '24.15.0', loader)
  expect(provider.diagnostic().code).toBe('UNKNOWN')
  await Promise.all([provider.ensureReady(), provider.ensureReady()])
  expect(loader).toHaveBeenCalledTimes(1)
  expect(provider.diagnostic().code).toBe('PROVIDER_LOAD_FAILED')
  expect(provider.diagnostic().retryAt).toBeGreaterThan(Date.now())
  await provider.ensureReady()
  expect(provider.diagnostic().code).toBe('PROVIDER_INIT_FAILED')
  await provider.ensureReady()
  expect(provider.available()).toBe(true)
  const callback = jest.fn()
  provider.notify({ id: 'test', title: 'test', body: 'test', sound: false }, callback)
  expect(callback).toHaveBeenCalledWith(undefined, true)
  expect(provider.diagnostic().code).toBe('NOTIFICATION_SEND_FAILED')
  await provider.ensureReady()
  expect(provider.available()).toBe(true)
  expect(provider.diagnostic().retryAt).toBeUndefined()
  provider.dispose()
  await provider.ensureReady()
  expect(provider.diagnostic().code).toBe('STOPPED')
})

test('通知恢复不补发降级期间的审批，只提醒新审批', async () => {
  const f = fixture()
  f.setUnavailable()
  const first = f.queue.request(f.request('git.status'), f.workspace)
  await f.service.refresh()
  expect(f.service.browserFallback()).toBe(false)
  expect(f.sent).toHaveLength(0)
  f.queue.answer(f.queue.list()[0].id, false)
  await first
  const second = f.queue.request(f.request('git.status'), f.workspace)
  expect(f.sent).toHaveLength(1)
  f.queue.answer(f.queue.list()[0].id, false)
  await second
  f.service.dispose()
})

test('旧 Node 版本仅禁用原生通知，审批队列仍可正常处理', async () => {
  const loader = jest.fn(async () => () => ({ notify: jest.fn() }))
  const f = fixture(new NodeNotifierProvider('win32', '24.12.0', loader))
  await f.service.refresh()
  expect(f.service.state()).toMatchObject({
    available: false,
    enabled: true,
    diagnostic: { code: 'UNSUPPORTED_NODE_VERSION', nodeVersion: '24.12.0' },
  })
  expect(f.service.browserFallback()).toBe(true)
  expect(loader).not.toHaveBeenCalled()
  const result = f.queue.request(f.request('git.status'), f.workspace)
  expect(f.queue.answer(f.queue.list()[0].id, true)).toBe(true)
  await expect(result).resolves.toMatchObject({ approved: true })
  f.service.dispose()
})

const commandApproval = (text: string, quickApprovalText?: string): WriteApprovalInfo => ({
  id: 'test',
  workspaceId: 'workspace',
  workspaceName: 'rcm(win)',
  path: '',
  operation: 'command.run',
  bytes: 0,
  preview: '',
  truncated: false,
  itemCount: 0,
  command: { text, cwd: 'C:/private/workspace', registered: false },
  quickApprovalText,
  createdAt: 1,
  expiresAt: 60000,
})

test('复杂命令详情独立于快捷审批且不展示绝对工作目录', () => {
  const approval = commandApproval('node -e "console.log(\'RCM approval test\')"')
  const view = approvalMessage(approval, false, true)
  expect(view.title).toBe('RCM · 命令执行审批')
  expect(view.body).toContain(approval.command!.text)
  expect(view.body).not.toContain(approval.command!.cwd)
  expect(view.actions).toEqual(['查看详情'])
  expect(approvalMessage(approval, true, true).actions).toEqual(['拒绝', '查看详情'])
  expect(approvalMessage(approval, true, false).body).not.toContain('node -e')
})

test('仅显示完整安全参数时允许快捷批准，隐藏、敏感、截断时禁止', () => {
  const simple = commandApproval('node --version', 'node --version')
  expect(approvalMessage(simple, true, true).actions).toContain('批准')
  expect(approvalMessage(simple, true, false).actions).not.toContain('批准')
  const secret = commandApproval('curl --token private-value', 'curl --token private-value')
  const hidden = approvalMessage(secret, true, true)
  expect(hidden.body).not.toContain('private-value')
  expect(hidden.actions).not.toContain('批准')
  const long = 'node ' + 'a'.repeat(150)
  const shortened = approvalMessage(commandApproval(long, long), true, true)
  expect(shortened.body).toContain('…')
  expect(shortened.actions).not.toContain('批准')
})

test('文件与 Git 审批展示摘要，不泄露正文、搜索词和提交说明', () => {
  const base = commandApproval('node --version')
  const write = approvalContent(
    {
      ...base,
      operation: 'file.write',
      path: 'README.md',
      preview: 'secret file body',
      bytes: 123,
    },
    true,
  )
  expect(write.body).toContain('README.md · 123 字节')
  expect(write.body).not.toContain('secret file body')
  const search = approvalContent(
    { ...base, operation: 'file.search', path: 'src', preview: 'private search query' },
    true,
  )
  expect(search.body).toContain('src')
  expect(search.body).not.toContain('private search query')
  const commit = approvalContent(
    { ...base, operation: 'git.commit', preview: 'private commit message' },
    true,
  )
  expect(commit.body).toContain('提交暂存区变更')
  expect(commit.body).not.toContain('private commit message')
  const move = approvalContent({ ...base, operation: 'file.move', path: 'old.ts → new.ts' }, true)
  expect(move.body).toContain('old.ts → new.ts')
  expect(eventContent('任务完成', 'ok').title).toBe('RCM · 任务完成')
  expect(eventContent('RCM 任务结果通知', 'ok').title).toBe('RCM 任务结果通知')
})

test('历史通知配置默认隐藏详情，不重置已有通知开关', () => {
  const { showApprovalDetails: _omitted, ...old } = DEFAULT_NOTIFICATION_SETTINGS
  const result = NotificationSettingsSchema.parse({ ...old, enabled: true, quickApproval: true })
  expect(result).toMatchObject({ enabled: true, quickApproval: true, showApprovalDetails: false })
})

test('Windows 正文显式使用 RCM 图标以防 SnoreToast 默认图标，撤回保持同一应用身份', () => {
  const options = { title: 'RCM', message: 'test', actions: ['拒绝', '查看详情'] }
  expect(windowsNotificationOptions(options, true, 'rcm.png')).toEqual({
    ...options,
    appID: notificationAppId,
    icon: 'rcm.png',
  })
  expect(windowsNotificationOptions({ remove: 42 }, true, 'rcm.png')).toEqual({
    remove: 42,
    appID: notificationAppId,
  })
  expect(windowsNotificationOptions(options, false, 'rcm.png')).toEqual({
    ...options,
    icon: 'rcm.png',
  })
  expect(windowsNotificationOptions({ remove: 42 }, false, 'rcm.png')).toEqual({ remove: 42 })
  expect(windowsNotificationOptions(options, false)).toEqual(options)
})

test('通知专用 Logo 圆角透明且中心保留原图，不修改品牌源图', async () => {
  const logo = await notificationLogo()
  const png = await pngIcon(logo, 128)
  const rounded = await roundedPngIcon(logo, 128)
  expect(rounded.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  expect(rounded.length).toBeLessThan(200 * 1024)
  const original = await sharp(png).ensureAlpha().raw().toBuffer()
  const pixels = await sharp(rounded).ensureAlpha().raw().toBuffer()
  expect(pixels[3]).toBe(0)
  expect(pixels[(128 * 128 - 1) * 4 + 3]).toBe(0)
  const center = (64 * 128 + 64) * 4
  expect(pixels.subarray(center, center + 4)).toEqual(original.subarray(center, center + 4))
  expect(await notificationLogo()).toEqual(logo)
})

test('关闭系统通知时不自动初始化应用身份，手动重新检测才初始化', async () => {
  const loader = jest.fn(async () => () => ({ notify: jest.fn(), branding: 'registered' as const }))
  const f = fixture(new NodeNotifierProvider('win32', '24.15.0', loader))
  f.config.notifications!.enabled = false
  await f.service.refresh()
  expect(loader).not.toHaveBeenCalled()
  await f.service.refresh(true)
  expect(loader).toHaveBeenCalledTimes(1)
  expect(f.service.state().diagnostic.branding).toBe('registered')
  expect(f.service.state().enabled).toBe(false)
  f.service.dispose()
})

test('品牌降级时可重试，活动通知期间保持原有适配器', async () => {
  const notify = jest.fn()
  const loader = jest
    .fn()
    .mockResolvedValueOnce(() => ({ notify, branding: 'default' as const }))
    .mockResolvedValueOnce(() => ({ notify, branding: 'registered' as const }))
  const provider = new NodeNotifierProvider('win32', '24.15.0', loader)
  await provider.ensureReady()
  expect(provider.diagnostic().branding).toBe('default')
  provider.notify({ id: 'test', title: 'test', body: 'test', sound: false }, jest.fn())
  await provider.ensureReady()
  expect(loader).toHaveBeenCalledTimes(1)
  provider.remove('test')
  await provider.ensureReady()
  expect(loader).toHaveBeenCalledTimes(2)
  expect(provider.diagnostic().branding).toBe('registered')
  provider.dispose()
})
