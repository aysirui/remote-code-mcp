import { once } from 'node:events'

import sharp from 'sharp'

import {
  type ApprovalEvent,
  DEFAULT_NOTIFICATION_SETTINGS,
  DeviceNotificationStateSchema,
  type NotificationEnvironment,
  NotificationSettingsSchema,
  type RpcRequest,
} from '@rcm/protocol'

import { LocalLaunchTickets } from '../src/local/launch/launch-ticket'
import { LocalEvents } from '../src/local/local-events'
import { startLocalServer } from '../src/local/local-server'
import { approvalContent, eventContent } from '../src/notifications/notification-content'
import { approvalMessage } from '../src/notifications/notification-policy'
import { NotificationService } from '../src/notifications/notification-service'
import {
  notificationAppId,
  notificationLogo,
  pngIcon,
  roundedPngIcon,
} from '../src/notifications/providers/branding'
import { inspectMacEnvironment } from '../src/notifications/providers/macos-environment'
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
import { inspectWindowsEnvironment } from '../src/notifications/providers/windows-environment'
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
  expect(f.sent[0].actions).toContain('approve')
  f.service.reconcile()
  expect(f.sent).toHaveLength(1)
  f.callbacks.get(id)?.('approve')
  await expect(result).resolves.toMatchObject({ approved: true })
  expect(f.queue.answerRemote('rpc', id, false)).toBe(false)
  expect(events.at(-1)).toMatchObject({ kind: 'approval-closed', status: 'approved' })
  expect(f.remove).toHaveBeenCalledWith(id)
  f.service.dispose()
})

test('完整高风险命令通过原生按钮人工批准，复用一次性审批队列', async () => {
  const f = fixture()
  f.workspace.root = process.cwd()
  const result = f.queue.request(
    f.request('command.run', { executable: 'npm', args: ['publish'] }),
    f.workspace,
  )
  const approval = f.queue.list()[0]
  expect(approval.command?.reason).toMatch(/^(高风险|风险不确定)：/)
  expect(f.sent[0].body).toContain('命令：npm publish')
  expect(f.sent[0].actions).toEqual(['deny', 'approve', 'review'])
  f.callbacks.get(approval.id)?.('approve')
  await expect(result).resolves.toMatchObject({ approved: true })
  expect(f.queue.list()).toHaveLength(0)
  f.service.dispose()
})

test('复杂文件写入只允许拒绝或查看，通知关闭不等于拒绝', async () => {
  const f = fixture()
  const result = f.queue.request(
    f.request('file.write', { path: 'README.md', content: 'secret' }),
    f.workspace,
  )
  const id = f.queue.list()[0].id
  expect(f.sent[0].actions).toEqual(['deny', 'review'])
  expect(f.sent[0].body).not.toContain('secret')
  f.callbacks.get(id)?.('approve')
  f.callbacks.get(id)?.()
  expect(f.queue.list()).toHaveLength(1)
  f.callbacks.get(id)?.('review')
  expect(f.open).toHaveBeenCalledTimes(1)
  f.callbacks.get(id)?.('deny')
  await expect(result).resolves.toMatchObject({ approved: false })
  f.service.dispose()
})

test('Bot 已处理、快捷审批关闭或设备策略停用后，旧通知不能批准', async () => {
  const f = fixture()
  const first = f.queue.request(f.request('git.status'), f.workspace)
  const firstId = f.queue.list()[0].id
  f.queue.answer(firstId, false)
  f.callbacks.get(firstId)?.('approve')
  await expect(first).resolves.toMatchObject({ approved: false })
  const second = f.queue.request(f.request('git.status'), f.workspace)
  const secondId = f.queue.list()[0].id
  f.config.notifications!.quickApproval = false
  f.callbacks.get(secondId)?.('approve')
  expect(f.queue.list()).toHaveLength(1)
  f.config.servers[0].notificationsEnabled = false
  f.service.reconcile()
  f.callbacks.get(secondId)?.('approve')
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
  expect(decodeAction('win32', 'Approve', undefined, ['approve'])).toBe('approve')
  expect(decodeAction('win32', 'dismissed', undefined, ['approve'])).toBeUndefined()
  expect(
    decodeAction(
      'darwin',
      undefined,
      { activationType: 'actionClicked', activationValue: '拒绝' },
      ['deny'],
    ),
  ).toBe('deny')
  expect(
    decodeAction('darwin', undefined, { activationType: 'replied', activationValue: '批准' }, [
      'approve',
    ]),
  ).toBeUndefined()
  expect(supportsNotifierNode('24.12.0')).toBe(false)
  expect(supportsNotifierNode('24.15.0')).toBe(true)
  expect(supportsNotifierNode('22.22.2')).toBe(true)
})

test('通知打开详情凭据一次有效且会过期', () => {
  jest.useFakeTimers()
  try {
    const launch = new LocalLaunchTickets()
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
  command: {
    text,
    cwd: 'C:/private/workspace',
    directoryLabel: '工作区根目录',
    registered: false,
    reason: '工作区策略要求人工确认',
  },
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
  expect(view.actions).toEqual(['review'])
  expect(approvalMessage(approval, true, true).actions).toEqual(['deny', 'review'])
  expect(approvalMessage(approval, true, false).body).not.toContain('node -e')
  expect(approvalMessage(approval, true, false).actions).toEqual(['review'])
})

test('高风险命令展示真实命令和审批原因，详情隐藏时不允许盲目拒绝', () => {
  const approval = commandApproval('git reset --hard HEAD', 'git reset --hard HEAD')
  approval.command!.reason = '高风险：可能丢弃工作区修改（GIT_RESET）'
  const view = approvalMessage(approval, true, true)
  expect(view.title).toBe('RCM · 高风险命令审批')
  expect(view.body).toContain('工作区：rcm(win)')
  expect(view.body).toContain('命令：git reset --hard HEAD')
  expect(view.body).toContain('审批原因：高风险：可能丢弃工作区修改')
  expect(view.body).not.toContain('command.run')
  expect(view.body).toContain('工作目录：工作区根目录')
  expect(view.body).toContain('授权范围：仅本次，不登记')
  expect(view.actions).toEqual(['deny', 'approve', 'review'])
  expect(
    approvalMessage(
      {
        ...approval,
        command: { ...approval.command!, reason: '高风险：' + '风险描述'.repeat(60) },
      },
      true,
      true,
    ).actions,
  ).not.toContain('approve')
  const hidden = approvalMessage(approval, true, false)
  expect(hidden.title).toBe(view.title)
  expect(hidden.body).not.toContain('git reset')
  expect(hidden.actions).toEqual(['review'])
  expect(decodeAction('win32', 'activate', undefined, hidden.actions)).toBe('review')
  expect(
    decodeAction('darwin', undefined, { activationType: 'contentsClicked' }, hidden.actions),
  ).toBe('review')
  expect(decodeAction('win32', 'deny', undefined, hidden.actions)).toBeUndefined()
})

test('仅显示完整安全参数时允许快捷批准，隐藏、敏感、截断时禁止', () => {
  const simple = commandApproval('node --version', 'node --version')
  expect(approvalMessage(simple, true, true).actions).toEqual(['deny', 'approve', 'review'])
  expect(approvalMessage(simple, true, false).actions).not.toContain('approve')
  const secret = commandApproval('curl --token private-value', 'curl --token private-value')
  const hidden = approvalMessage(secret, true, true)
  expect(hidden.body).not.toContain('private-value')
  expect(hidden.actions).toEqual(['review'])
  const long = 'node ' + 'a'.repeat(150)
  const shortened = approvalMessage(commandApproval(long, long), true, true)
  expect(shortened.body).toContain('…')
  expect(shortened.actions).toEqual(['review'])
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

test('通知配置默认显示详情，保留显式关闭的隐私选项及其他通知开关', () => {
  const { showApprovalDetails: _omitted, ...old } = DEFAULT_NOTIFICATION_SETTINGS
  const result = NotificationSettingsSchema.parse({ ...old, enabled: true, quickApproval: true })
  expect(result).toMatchObject({ enabled: true, quickApproval: true, showApprovalDetails: true })
  expect(
    NotificationSettingsSchema.parse({ ...result, showApprovalDetails: false }).showApprovalDetails,
  ).toBe(false)
})

test('Windows 正文显式使用 RCM 图标以防 SnoreToast 默认图标，撤回保持同一应用身份', () => {
  const options = { title: 'RCM', message: 'test', actions: ['Deny', 'Review'] }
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

test('测试提交和底层无错误回调均不代表用户收到，确认后同步并保留结果', () => {
  const f = fixture()
  try {
    expect(f.service.state().test).toBeUndefined()
    expect(f.service.test()).toBe(true)
    const pending = f.service.state().test!
    expect(pending.status).toBe('pending')
    expect(f.sent[0].expiresAt).toBe(pending.expiresAt)
    expect(f.service.test()).toBe(false)
    f.callbacks.get(pending.id)?.()
    expect(f.service.state().test?.status).toBe('pending')
    expect(f.service.confirmTest('wrong-id', true)).toBe(false)
    expect(f.service.confirmTest(pending.id, true)).toBe(true)
    expect(f.service.confirmTest(pending.id, false)).toBe(false)
    expect(f.remove).toHaveBeenCalledWith(pending.id)
    expect(DeviceNotificationStateSchema.parse(f.service.state()).test).toMatchObject({
      id: pending.id,
      status: 'received',
      completedAt: expect.any(Number),
    })
    expect(f.changed).toHaveBeenCalledTimes(2)
    expect(f.service.test()).toBe(true)
    const next = f.service.state().test!
    expect(next.id).not.toBe(pending.id)
    expect(f.service.confirmTest(pending.id, true)).toBe(false)
    expect(f.service.confirmTest(next.id, false)).toBe(true)
    expect(f.service.state().test?.status).toBe('notReceived')
    expect(f.service.state().available).toBe(true)
  } finally {
    f.service.dispose()
  }
})

test('测试确认超时或通知关闭后旧确认不能生效，重新测试可恢复', () => {
  jest.useFakeTimers()
  const f = fixture()
  try {
    expect(f.service.test()).toBe(true)
    const id = f.service.state().test!.id
    jest.advanceTimersByTime(120001)
    expect(f.service.state().test?.status).toBe('expired')
    expect(f.remove).toHaveBeenCalledWith(id)
    expect(f.service.confirmTest(id, true)).toBe(false)
    expect(f.service.test()).toBe(true)
    const next = f.service.state().test!.id
    f.config.notifications!.enabled = false
    f.service.reconcile()
    expect(f.service.state().test?.status).toBe('invalidated')
    expect(f.service.confirmTest(next, true)).toBe(false)
    expect(f.remove).toHaveBeenCalledWith(next)
    f.config.notifications!.enabled = true
    expect(f.service.test()).toBe(true)
  } finally {
    f.service.dispose()
    jest.useRealTimers()
  }
})

test('测试发送失败独立于权限检测，并使先前收到确认在后续发送故障时失效', () => {
  const f = fixture()
  try {
    f.service.test()
    const first = f.service.state().test!.id
    f.callbacks.get(first)?.(undefined, true)
    expect(f.service.state().test?.status).toBe('failed')
    expect(f.service.confirmTest(first, true)).toBe(false)
    expect(f.service.test()).toBe(true)
    expect(f.service.confirmTest(f.service.state().test!.id, true)).toBe(true)
    expect(f.service.emit('taskResult', 'test', 'test', 'event')).toBe(true)
    f.setUnavailable()
    f.callbacks.get('event')?.(undefined, true)
    expect(f.service.state().test?.status).toBe('invalidated')
  } finally {
    f.service.dispose()
  }
})

test('系统明确禁止时降级，重新检测恢复而不重建正常组件；未知不等于禁止', async () => {
  let environment: NotificationEnvironment = {
    permission: 'allowed',
    permissionReason: 'Enabled',
    desktopSession: 'interactive',
  }
  const inspectEnvironment = jest.fn(async () => environment)
  const notify = jest.fn()
  const loader = jest.fn(async () => () => ({
    notify,
    inspectEnvironment,
    branding: 'registered' as const,
  }))
  const provider = new NodeNotifierProvider('win32', '24.15.0', loader)
  const f = fixture(provider)
  try {
    await f.service.refresh()
    expect(f.service.state().diagnostic).toMatchObject({
      code: 'AVAILABLE',
      componentReady: true,
      environment,
    })
    expect(f.service.test()).toBe(true)
    f.service.confirmTest(f.service.state().test!.id, true)
    environment = {
      permission: 'denied',
      permissionReason: 'DisabledForApplication',
      desktopSession: 'interactive',
    }
    await f.service.refresh(true)
    expect(f.service.state().diagnostic).toMatchObject({
      code: 'PERMISSION_DENIED',
      componentReady: true,
    })
    expect(f.service.state().test?.status).toBe('invalidated')
    expect(f.service.browserFallback()).toBe(true)
    expect(f.service.test()).toBe(false)
    environment = { permission: 'unknown', desktopSession: 'unavailable' }
    await f.service.refresh(true)
    expect(f.service.state().diagnostic.code).toBe('DESKTOP_SESSION_UNAVAILABLE')
    environment = { permission: 'unknown', desktopSession: 'unknown' }
    await f.service.refresh(true)
    expect(f.service.state().available).toBe(true)
    expect(f.service.state().diagnostic.retryAt).toBeUndefined()
    expect(loader).toHaveBeenCalledTimes(1)
    expect(inspectEnvironment).toHaveBeenCalledTimes(4)
  } finally {
    f.service.dispose()
  }
})

test('适配器重新创建后旧的成功测试证据失效', async () => {
  const notify = jest.fn()
  const loader = jest
    .fn()
    .mockResolvedValueOnce(() => ({ notify, branding: 'default' }))
    .mockResolvedValueOnce(() => ({ notify, branding: 'registered' }))
  const f = fixture(new NodeNotifierProvider('win32', '24.15.0', loader))
  try {
    await f.service.refresh()
    f.service.test()
    f.service.confirmTest(f.service.state().test!.id, true)
    await f.service.refresh(true)
    expect(f.service.state().diagnostic.branding).toBe('registered')
    expect(f.service.state().test?.status).toBe('invalidated')
  } finally {
    f.service.dispose()
  }
})

test('Windows 仅接受明确的 WinRT 枚举值，未知身份和命令失败不推断权限', async () => {
  const run = jest.fn(async () =>
    JSON.stringify({
      permission: 'allowed',
      permissionReason: 'Enabled',
      desktopSession: 'interactive',
    }),
  )
  await expect(inspectWindowsEnvironment(true, run)).resolves.toMatchObject({
    permission: 'allowed',
    desktopSession: 'interactive',
  })
  const [executable, args] = run.mock.calls[0] as unknown as [string, string[]]
  expect(executable).toContain('powershell.exe')
  expect(args).toContain('-NonInteractive')
  expect(Buffer.from(args.at(-1)!, 'base64').toString('utf16le')).toContain(notificationAppId)
  await expect(inspectWindowsEnvironment(false, run)).resolves.toMatchObject({
    permission: 'unknown',
    desktopSession: 'interactive',
  })
  run.mockResolvedValueOnce(
    JSON.stringify({
      permission: 'denied',
      permissionReason: 'DisabledByGroupPolicy',
      desktopSession: 'unavailable',
    }),
  )
  await expect(inspectWindowsEnvironment(true, run)).resolves.toMatchObject({
    permission: 'denied',
    permissionReason: 'DisabledByGroupPolicy',
    desktopSession: 'unavailable',
  })
  run.mockResolvedValueOnce(
    JSON.stringify({
      permission: 'denied',
      permissionReason: 'made-up',
      desktopSession: 'unknown',
    }),
  )
  await expect(inspectWindowsEnvironment(true, run)).resolves.toMatchObject({
    permission: 'unknown',
  })
  run.mockRejectedValueOnce(Error('powershell failed'))
  await expect(inspectWindowsEnvironment(true, run)).resolves.toMatchObject({
    permission: 'unknown',
    desktopSession: 'unknown',
  })
})

test('macOS 控制台用户匹配不是通知权限授权，其他用户登录时不推断会话不可用', async () => {
  const run = jest.fn(async () => '501\n')
  await expect(inspectMacEnvironment(run, 501)).resolves.toMatchObject({
    permission: 'unsupported',
    desktopSession: 'console-user',
  })
  await expect(inspectMacEnvironment(run, 502)).resolves.toMatchObject({
    permission: 'unsupported',
    desktopSession: 'unknown',
  })
  run.mockRejectedValueOnce(Error('stat failed'))
  await expect(inspectMacEnvironment(run, 501)).resolves.toMatchObject({
    permission: 'unsupported',
    desktopSession: 'unknown',
  })
})

test('本地测试通知接口受管理认证保护，确认必须关联当前测试且参数有效', async () => {
  const f = fixture()
  const server = startLocalServer({
    port: 0,
    localKey: 'local-notification-key',
    config: f.config,
    approvals: f.queue,
    events: new LocalEvents(),
    notifications: f.service,
    status: () => ({ online: true }),
    connect: () => {},
    disconnect: () => {},
    sync: async () => {},
  })
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + (server.address() as { port: number }).port
  const request = (route: string, data?: object, authenticated = true) =>
    fetch(base + '/local/api/notifications/' + route, {
      method: 'POST',
      headers: {
        Origin: base,
        'Content-Type': 'application/json',
        ...(authenticated ? { Authorization: 'Bearer local-notification-key' } : {}),
      },
      ...(data ? { body: JSON.stringify(data) } : {}),
    })
  try {
    expect((await request('test', undefined, false)).status).toBe(401)
    const response = await request('test')
    expect(response.status).toBe(200)
    const { state } = (await response.json()) as { state: ReturnType<typeof f.service.state> }
    const id = state.test!.id
    expect(state.test?.status).toBe('pending')
    expect((await request('test')).status).toBe(409)
    expect((await request('test/confirm', { id, received: 'true' })).status).toBe(400)
    expect((await request('test/confirm', { id, received: true }, false)).status).toBe(401)
    const confirm = await request('test/confirm', { id, received: true })
    expect(confirm.status).toBe(200)
    expect(await confirm.json()).toMatchObject({ state: { test: { id, status: 'received' } } })
    expect((await request('test/confirm', { id, received: false })).status).toBe(409)
  } finally {
    f.service.dispose()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('Windows 原生适配器稳定按钮回传贯穿真实审批队列，并拒绝未知或过期回调', async () => {
  type Callback = (
    error: unknown,
    response: unknown,
    metadata?: { activationType?: string; activationValue?: string },
  ) => void
  const native = jest.fn((_options: Record<string, unknown>, _callback: Callback) => {})
  const provider = new NodeNotifierProvider('win32', '24.15.0', async () => () => ({
    notify: native,
  }))
  const f = fixture(provider)
  await f.service.refresh()
  const events: ApprovalEvent[] = []
  const pending = f.queue.request(f.request('git.status'), f.workspace, (event) =>
    events.push(event),
  )
  const [options, callback] = native.mock.calls[0]
  expect(options.actions).toEqual(['Deny', 'Approve', 'Review'])
  callback(null, 'dismissed')
  callback(null, 'unknown')
  expect(f.queue.list()).toHaveLength(1)
  callback(null, 'approve')
  await expect(pending).resolves.toMatchObject({ approved: true })
  expect(f.queue.list()).toHaveLength(0)
  expect(events.at(-1)).toMatchObject({ kind: 'approval-closed', status: 'approved' })
  callback(null, 'deny')
  expect(events.filter((event) => event.kind === 'approval-closed')).toHaveLength(1)
  f.service.dispose()
})
