import sharp from 'sharp'

import { pngIcon, roundedPngIcon } from '../src/adapters/branding'
import { inspectMacEnvironment } from '../src/adapters/macos/environment'
import { decodeEvent } from '../src/adapters/node-notifier/callback'
import type { NativeCallback } from '../src/adapters/node-notifier/types'
import { windowsNotificationOptions } from '../src/adapters/windows'
import { inspectWindowsEnvironment, windowsDefaultAppId } from '../src/adapters/windows/environment'
import type { NotificationButton } from '../src/core'
import { Notifier, supportsNotifierNode } from '../src/core'

test('通知版本范围独立于 Runtime，拒绝不在范围内的版本及预发布版本', () => {
  for (const version of ['22.22.1', '23.0.0', '24.14.99', '25.0.0', '26.0.0-rc.1'])
    expect(supportsNotifierNode(version)).toBe(false)
  for (const version of ['22.22.2', '24.15.0', '24.16.0', '26.0.0'])
    expect(supportsNotifierNode(version)).toBe(true)
})

test('不可用平台及 Node 版本不加载通知组件', async () => {
  const loader = jest.fn(async () => () => ({ notify: jest.fn() }))
  const linux = new Notifier({}, 'linux', '24.15.0', loader)
  const old = new Notifier({}, 'win32', '24.12.0', loader)
  await Promise.all([linux.refresh(), old.refresh()])
  expect(linux.getStatus().code).toBe('UNSUPPORTED_PLATFORM')
  expect(old.getStatus().code).toBe('UNSUPPORTED_NODE_VERSION')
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
  const provider = new Notifier({}, 'win32', '24.15.0', loader)
  expect(provider.getStatus().code).toBe('UNKNOWN')
  await Promise.all([provider.refresh(), provider.refresh()])
  expect(loader).toHaveBeenCalledTimes(1)
  expect(provider.getStatus().code).toBe('PROVIDER_LOAD_FAILED')
  expect(provider.getStatus().retryAt).toBeGreaterThan(Date.now())
  await provider.refresh()
  expect(provider.getStatus().code).toBe('PROVIDER_INIT_FAILED')
  await provider.refresh()
  expect(provider.available()).toBe(true)
  const callback = jest.fn()
  provider.notify({ id: 'test', title: 'test', body: 'test', sound: false }, callback)
  expect(callback).toHaveBeenCalledWith({ type: 'error', code: 'NOTIFICATION_SEND_FAILED' })
  expect(provider.getStatus().code).toBe('NOTIFICATION_SEND_FAILED')
  await provider.refresh()
  expect(provider.available()).toBe(true)
  expect(provider.getStatus().retryAt).toBeUndefined()
  provider.dispose()
  await provider.refresh()
  expect(provider.getStatus().code).toBe('STOPPED')
})

test('Windows 发送及撤回使用已验证身份，默认身份不传 appID，保留正文图标', () => {
  const options = { title: 'RCM', message: 'test', actions: ['Deny', 'Review'] }
  expect(windowsNotificationOptions(options, { icon: 'rcm.png' })).toEqual({
    ...options,
    icon: 'rcm.png',
  })
  expect(
    windowsNotificationOptions(
      { ...options, appID: 'com.aysirui.rcm.runtime', appName: 'RCM' },
      { icon: 'rcm.png' },
    ),
  ).toEqual({
    ...options,
    icon: 'rcm.png',
  })
  expect(windowsNotificationOptions({ remove: 42 }, { icon: 'rcm.png' })).toEqual({ remove: 42 })
  expect(windowsNotificationOptions(options)).toEqual(options)
  const identity = { appId: 'demo.app', icon: 'rcm.png' }
  expect(windowsNotificationOptions(options, identity)).toEqual({
    ...options,
    appID: 'demo.app',
    icon: 'rcm.png',
  })
  expect(windowsNotificationOptions({ remove: 42, appID: 'other.app' }, identity)).toEqual({
    remove: 42,
    appID: 'demo.app',
  })
})

test('通知专用 Logo 圆角透明且中心保留原图，不修改品牌源图', async () => {
  const logo = await sharp({
    create: { width: 128, height: 128, channels: 4, background: '#467abc' },
  })
    .png()
    .toBuffer()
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
})

test('品牌降级时可重试，活动通知期间保持原有适配器', async () => {
  const notify = jest.fn()
  const loader = jest
    .fn()
    .mockResolvedValueOnce(() => ({ notify, branding: 'default' as const }))
    .mockResolvedValueOnce(() => ({ notify, branding: 'registered' as const }))
  const provider = new Notifier(
    {
      brand: {
        appName: 'Demo',
        appId: 'demo.app',
        directory: '/unused',
        logo: async () => Buffer.alloc(0),
      },
    },
    'darwin',
    '24.15.0',
    loader,
  )
  await provider.refresh()
  expect(provider.getStatus().branding).toBe('default')
  provider.notify({ id: 'test', title: 'test', body: 'test', sound: false }, jest.fn())
  await provider.refresh()
  expect(loader).toHaveBeenCalledTimes(1)
  provider.remove('test')
  await provider.refresh()
  expect(loader).toHaveBeenCalledTimes(2)
  expect(provider.getStatus().branding).toBe('registered')
  provider.dispose()
})

test('Windows 默认身份为正常交互路径，重新检测不重建已就绪的适配器', async () => {
  const notify = jest.fn()
  const loader = jest.fn(async () => () => ({ notify, branding: 'default' as const }))
  const provider = new Notifier({}, 'win32', '24.15.0', loader)
  await provider.refresh()
  await provider.refresh()
  expect(provider.getStatus().branding).toBe('default')
  expect(loader).toHaveBeenCalledTimes(1)
  provider.dispose()
})

test('Windows 仅接受明确的 WinRT 枚举值，未知身份和命令失败不推断权限', async () => {
  const run = jest.fn(async () =>
    JSON.stringify({
      permission: 'allowed',
      permissionReason: 'Enabled',
      desktopSession: 'interactive',
    }),
  )
  await expect(inspectWindowsEnvironment(run, 'x64')).resolves.toMatchObject({
    permission: 'allowed',
    desktopSession: 'interactive',
  })
  const [executable, args] = run.mock.calls[0] as unknown as [string, string[]]
  expect(executable).toContain('powershell.exe')
  expect(args).toContain('-NonInteractive')
  expect(Buffer.from(args.at(-1)!, 'base64').toString('utf16le')).toContain(windowsDefaultAppId)
  await expect(inspectWindowsEnvironment(run, 'x64', 'demo.app')).resolves.toMatchObject({
    permission: 'allowed',
  })
  expect(
    Buffer.from((run.mock.calls[1] as unknown as [string, string[]])[1].at(-1)!, 'base64').toString(
      'utf16le',
    ),
  ).toContain('demo.app')
  await expect(inspectWindowsEnvironment(run, 'ia32')).resolves.toMatchObject({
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
  await expect(inspectWindowsEnvironment(run, 'x64')).resolves.toMatchObject({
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
  await expect(inspectWindowsEnvironment(run, 'x64')).resolves.toMatchObject({
    permission: 'unknown',
  })
  run.mockRejectedValueOnce(Error('powershell failed'))
  await expect(inspectWindowsEnvironment(run, 'x64')).resolves.toMatchObject({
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

const buttons: NotificationButton[] = [
  { id: 'accept', label: 'Approve' },
  { id: 'decline', label: 'Deny' },
  { id: 'details', label: 'Review' },
]

test('Windows 原生按钮标签映射通用 ID，空回调和矛盾事件不能成为按钮动作', () => {
  for (const button of buttons) {
    expect(
      decodeEvent(
        'win32',
        button.label.toLowerCase(),
        { action: 'buttonClicked', button: button.label, activationType: button.label },
        buttons,
      ),
    ).toEqual({ type: 'action', actionId: button.id })
    expect(decodeEvent('win32', button.label, { activationType: button.label }, buttons)).toEqual({
      type: 'action',
      actionId: button.id,
    })
  }
  expect(decodeEvent('win32', ' Deny\r\n', undefined, buttons)).toEqual({
    type: 'action',
    actionId: 'decline',
  })
  expect(decodeEvent('win32', 'Deny\u0000', undefined, buttons)).toEqual({
    type: 'action',
    actionId: 'decline',
  })
  expect(decodeEvent('win32', undefined, {}, buttons)).toEqual({ type: 'unknown' })
  expect(
    decodeEvent(
      'win32',
      'deny',
      { action: 'buttonClicked', button: 'Approve', activationType: 'Approve' },
      buttons,
    ),
  ).toEqual({ type: 'unknown' })
  expect(decodeEvent('win32', 'approve', { action: 'dismissed' }, buttons)).toEqual({
    type: 'dismissed',
  })
  expect(decodeEvent('win32', 'activate', undefined, buttons)).toEqual({ type: 'click' })
  expect(decodeEvent('win32', 'approve', undefined, [buttons[1]])).toEqual({ type: 'unknown' })
  expect(
    decodeEvent('darwin', undefined, { activationType: 'actionClicked', activationValue: '拒绝' }, [
      { id: 'decline', label: '拒绝' },
    ]),
  ).toEqual({ type: 'action', actionId: 'decline' })
  expect(
    decodeEvent('darwin', undefined, { activationType: 'replied', activationValue: '拒绝' }, [
      { id: 'decline', label: '拒绝' },
    ]),
  ).toEqual({ type: 'unknown' })
  expect(decodeEvent('darwin', undefined, { activationType: 'contentsClicked' }, buttons)).toEqual({
    type: 'click',
  })
})

test('SDK 回调仅关联本条通知，过期、撤回、重复及替换后的旧回调无效', async () => {
  jest.useFakeTimers()
  const native = jest.fn((_options: Record<string, unknown>, _callback: NativeCallback) => {})
  const client = new Notifier({}, 'win32', '24.15.0', async () => () => ({ notify: native }))
  try {
    await client.refresh()
    const message = {
      id: 'test',
      title: 'test',
      body: 'test',
      buttons,
      expiresAt: Date.now() + 1000,
    }
    const event = jest.fn()
    client.notify(message, event)
    const [options, callback] = native.mock.calls[0]
    expect(options.actions).toEqual(['Approve', 'Deny', 'Review'])
    callback(null, undefined, {})
    expect(event).toHaveBeenLastCalledWith({ type: 'unknown' })
    callback(null, 'approve', {
      action: 'buttonClicked',
      button: 'Approve',
      activationType: 'Approve',
    })
    expect(event).toHaveBeenLastCalledWith({ type: 'action', actionId: 'accept' })
    callback(null, 'deny')
    expect(event).toHaveBeenCalledTimes(2)
    client.notify(message, event)
    const second = native.mock.calls.at(-1)![1]
    callback(null, 'deny')
    expect(event).toHaveBeenCalledTimes(2)
    jest.advanceTimersByTime(1001)
    expect(event).toHaveBeenLastCalledWith({ type: 'timeout' })
    second(null, 'approve')
    expect(event).toHaveBeenCalledTimes(3)
    const third = jest.fn()
    client.notify({ ...message, expiresAt: Date.now() + 1000 }, third)
    const stale = native.mock.calls.at(-1)![1]
    client.remove('test')
    stale(null, 'approve')
    expect(third).not.toHaveBeenCalled()
  } finally {
    client.dispose()
    jest.useRealTimers()
  }
})

test('重复标签不能映射到不同动作 ID，单条通知的显式图标优先于品牌图标', async () => {
  const native = jest.fn()
  const client = new Notifier({}, 'win32', '24.15.0', async () => () => ({ notify: native }))
  try {
    await client.refresh()
    expect(() =>
      client.notify({
        id: 'duplicate',
        title: 'demo',
        body: 'demo',
        buttons: [
          { id: 'one', label: 'OK' },
          { id: 'two', label: 'ok' },
        ],
      }),
    ).toThrow('INVALID_NOTIFICATION_BUTTONS')
    expect(native).not.toHaveBeenCalled()
    expect(
      windowsNotificationOptions({ title: 'demo', icon: 'explicit.png' }, { icon: 'brand.png' }),
    ).toMatchObject({ icon: 'explicit.png' })
  } finally {
    client.dispose()
  }
})

test('Windows 中文按钮的原生标签准确映射业务 ID，矛盾或未知中文回调不触发动作', () => {
  const chinese: NotificationButton[] = [
    { id: 'approve', label: '批准' },
    { id: 'deny', label: '拒绝' },
    { id: 'review', label: '查看详情' },
  ]
  for (const button of chinese) {
    expect(
      decodeEvent(
        'win32',
        button.label,
        {
          action: 'buttonClicked',
          button: button.label,
          activationType: button.label,
        },
        chinese,
      ),
    ).toEqual({ type: 'action', actionId: button.id })
  }
  expect(
    decodeEvent(
      'win32',
      '批准',
      { action: 'buttonClicked', button: '拒绝', activationType: '拒绝' },
      chinese,
    ),
  ).toEqual({ type: 'unknown' })
  expect(
    decodeEvent('win32', undefined, { action: 'buttonClicked', button: '查看并审批' }, chinese),
  ).toEqual({ type: 'unknown' })
  expect(decodeEvent('win32', '批准', { action: 'timedout' }, chinese)).toEqual({ type: 'timeout' })
})

test.each([
  ['timedout', 'timeout'],
  ['dismissed', 'dismissed'],
  ['hidden', 'dismissed'],
] as const)('原生 %s 提前结束交互，立即撤回且不再次回调', async (nativeAction, eventType) => {
  jest.useFakeTimers()
  const notify = jest.fn((_options: Record<string, unknown>, _callback: NativeCallback) => {})
  const client = new Notifier({}, 'win32', '24.15.0', async () => () => ({ notify }))
  try {
    await client.refresh()
    const event = jest.fn()
    client.notify(
      { id: 'interactive', title: '测试', body: '测试', buttons, expiresAt: Date.now() + 120000 },
      event,
    )
    const [options, callback] = notify.mock.calls[0]
    callback(null, nativeAction, { action: nativeAction })
    expect(event).toHaveBeenCalledWith({ type: eventType })
    expect(notify.mock.calls[1][0]).toEqual({ remove: options.id })
    callback(null, 'approve', { action: 'buttonClicked', button: 'Approve' })
    jest.advanceTimersByTime(120001)
    expect(event).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledTimes(2)
    expect(client.available()).toBe(true)
  } finally {
    client.dispose()
    jest.useRealTimers()
  }
})

test('普通通知原生横幅超时后仍保留原有效期，便于通知中心阅读及主动撤回', async () => {
  const notify = jest.fn((_options: Record<string, unknown>, _callback: NativeCallback) => {})
  const client = new Notifier({}, 'win32', '24.15.0', async () => () => ({ notify }))
  try {
    await client.refresh()
    const event = jest.fn()
    client.notify({ id: 'plain', title: '测试', body: '测试' }, event)
    const [options, callback] = notify.mock.calls[0]
    callback(null, 'timeout', { action: 'timedout' })
    expect(event).toHaveBeenCalledWith({ type: 'timeout' })
    expect(notify).toHaveBeenCalledTimes(1)
    client.remove('plain')
    expect(notify.mock.calls[1][0]).toEqual({ remove: options.id })
  } finally {
    client.dispose()
  }
})

test.each(['win32', 'darwin'] as const)('短时结果通知 %s 独立于通知有效期', async (platform) => {
  jest.useFakeTimers()
  const native = jest.fn((_options: Record<string, unknown>, _callback: NativeCallback) => {})
  const client = new Notifier({}, platform, '24.15.0', async () => () => ({ notify: native }))
  try {
    await client.refresh()
    const expiresAt = Date.now() + 60000
    client.notify({ id: 'result', title: '完成', body: 'ok', duration: 'short', expiresAt })
    expect(native.mock.calls[0][0]).toMatchObject(
      platform === 'win32' ? { duration: 'short' } : { timeout: 5 },
    )
    client.notify({ id: 'approval', title: '审批', body: '待处理', buttons, expiresAt })
    expect(native.mock.calls[1][0]).toMatchObject(
      platform === 'win32' ? { duration: 'long' } : { timeout: 60 },
    )
    jest.advanceTimersByTime(5000)
    expect(native).toHaveBeenCalledTimes(2)
    jest.advanceTimersByTime(55000)
    expect(native).toHaveBeenCalledTimes(4)
  } finally {
    client.dispose()
    jest.useRealTimers()
  }
})
