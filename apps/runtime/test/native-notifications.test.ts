import { once } from 'node:events'

import {
  type NotificationClient,
  notificationNodeRange,
  type NotificationOptions,
  Notifier,
} from '@rcm/notifier-sdk'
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
import { approvalMessage, type NotificationAction } from '../src/notifications/notification-policy'
import { NotificationService } from '../src/notifications/notification-service'
import { type WriteApprovalInfo, WriteApprovalQueue } from '../src/requests/write-approvals'
import type { Config, LocalWorkspace } from '../src/workspace/state'

function fixture(nativeProvider?: NotificationClient) {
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
  const sent: (NotificationOptions & { actions?: string[] })[] = []
  const remove = jest.fn()
  const open = jest.fn()
  const changed = jest.fn()
  let available = true
  const provider: NotificationClient = {
    supported: true,
    available: () => available,
    getStatus: () => ({
      code: available ? 'AVAILABLE' : 'NOTIFICATION_SEND_FAILED',
      platform: 'win32',
      arch: 'x64',
      nodeVersion: '24.15.0',
      nodeRange: notificationNodeRange,
    }),
    refresh: async () => {
      available = true
    },
    notify: (message, callback) => {
      sent.push({ ...message, actions: message.buttons?.map((button) => button.id) })
      callbacks.set(message.id, (action, failed) =>
        callback?.(
          failed
            ? { type: 'error', code: 'NOTIFICATION_SEND_FAILED' }
            : action
              ? { type: 'action', actionId: action }
              : { type: 'unknown' },
        ),
      )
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
  expect(approval.command?.reason).toMatch(/^高风险：/)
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
  const f = fixture(new Notifier({}, 'win32', '24.12.0', loader))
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

test('复杂命令详情独立于快捷审批且不展示绝对工作目录', () => {
  const text = 'node -e "console.log(\'RCM approval test\')"'
  const approval = commandApproval(text, text)
  const view = approvalMessage(approval, false, true)
  expect(view.title).toBe('RCM · 命令执行审批')
  expect(view.body).toContain(approval.command!.text)
  expect(view.body).not.toContain(approval.command!.cwd)
  expect(view.actions).toEqual(['review'])
  expect(approvalMessage(approval, true, true).actions).toEqual(['deny', 'approve', 'review'])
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

test('关闭系统通知时不自动初始化应用身份，手动重新检测才初始化', async () => {
  const loader = jest.fn(async () => () => ({ notify: jest.fn(), branding: 'registered' as const }))
  const f = fixture(new Notifier({}, 'win32', '24.15.0', loader))
  f.config.notifications!.enabled = false
  await f.service.refresh()
  expect(loader).not.toHaveBeenCalled()
  await f.service.refresh(true)
  expect(loader).toHaveBeenCalledTimes(1)
  expect(f.service.state().diagnostic.branding).toBe('registered')
  expect(f.service.state().enabled).toBe(false)
  f.service.dispose()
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
  const provider = new Notifier({}, 'win32', '24.15.0', loader)
  const f = fixture(provider)
  try {
    await f.service.refresh()
    expect(f.service.state().diagnostic).toMatchObject({
      code: 'AVAILABLE',
      componentReady: true,
      environment,
    })
    expect(f.service.emit('taskResult', 'test', 'ok')).toBe(true)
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
    expect(f.service.browserFallback()).toBe(true)
    expect(f.service.emit('taskResult', 'test', 'ok')).toBe(false)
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

test('通知刷新接口受管理认证保护，生产状态不包含测试会话', async () => {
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
    expect((await request('refresh', undefined, false)).status).toBe(401)
    const response = await request('refresh')
    expect(response.status).toBe(200)
    const { state } = (await response.json()) as { state: ReturnType<typeof f.service.state> }
    expect(DeviceNotificationStateSchema.parse(state)).toMatchObject({ available: true })
    expect(state).not.toHaveProperty('test')
    expect((await request('test')).status).toBe(404)
    expect((await request('test/confirm')).status).toBe(404)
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
  const provider = new Notifier({}, 'win32', '24.15.0', async () => () => ({
    notify: native,
  }))
  const f = fixture(provider)
  await f.service.refresh()
  const events: ApprovalEvent[] = []
  const pending = f.queue.request(f.request('git.status'), f.workspace, (event) =>
    events.push(event),
  )
  const [options, callback] = native.mock.calls[0]
  expect(options.actions).toEqual(['拒绝', '批准', '查看详情'])
  callback(null, 'unknown')
  expect(f.queue.list()).toHaveLength(1)
  callback(null, '批准', { activationType: '批准' })
  await expect(pending).resolves.toMatchObject({ approved: true })
  expect(f.queue.list()).toHaveLength(0)
  expect(events.at(-1)).toMatchObject({ kind: 'approval-closed', status: 'approved' })
  callback(null, '拒绝')
  expect(events.filter((event) => event.kind === 'approval-closed')).toHaveLength(1)
  f.service.dispose()
})

test('含引号和括号的完整命令允许快捷审批，但控制字符、敏感信息或超长内容仍不允许', async () => {
  const f = fixture()
  f.workspace.root = process.cwd()
  try {
    const result = f.queue.request(
      f.request('command.run', { executable: 'node', args: ['-e', 'console.log(1)'] }),
      f.workspace,
    )
    const approval = f.queue.list()[0]
    expect(approval.quickApprovalText).toBe(approval.command?.text)
    expect(f.sent[0].actions).toEqual(['deny', 'approve', 'review'])
    f.callbacks.get(approval.id)?.('deny')
    await expect(result).resolves.toMatchObject({ approved: false })
    const text = 'node -e "one\ntwo"'
    expect(approvalMessage(commandApproval(text, text), true, true).actions).toEqual(['review'])
  } finally {
    f.service.dispose()
  }
})

test('系统通知超时不结束业务审批、不重复弹窗，也不接受过期原生决定', async () => {
  const native = jest.fn(
    (
      _options: Record<string, unknown>,
      _callback: (error: unknown, response: unknown, metadata?: { action?: string }) => void,
    ) => {},
  )
  const provider = new Notifier({}, 'win32', '24.15.0', async () => () => ({ notify: native }))
  const f = fixture(provider)
  try {
    await f.service.refresh()
    const events: ApprovalEvent[] = []
    const pending = f.queue.request(f.request('git.status'), f.workspace, (event) =>
      events.push(event),
    )
    const id = f.queue.list()[0].id
    const [options, callback] = native.mock.calls[0]
    expect(options.actions).toEqual(['拒绝', '批准', '查看详情'])
    callback(null, 'timeout', { action: 'timedout' })
    expect(native.mock.calls[1][0]).toEqual({ remove: options.id })
    expect(f.queue.list()).toHaveLength(1)
    expect(f.queue.list()[0].id).toBe(id)
    expect(provider.available()).toBe(true)
    f.service.reconcile()
    expect(native).toHaveBeenCalledTimes(2)
    callback(null, '批准', { action: 'buttonClicked' })
    expect(f.queue.list()).toHaveLength(1)
    expect(f.queue.answerRemote('rpc', id, true)).toBe(true)
    await expect(pending).resolves.toMatchObject({ approved: true })
  } finally {
    f.queue.cancelAll()
    f.service.dispose()
  }
})
