import { randomInt } from 'node:crypto'
import path from 'node:path'

import { satisfies } from 'semver'

import { createMacAdapter } from '../adapters/macos'
import { callbackValue, decodeEvent } from '../adapters/node-notifier/callback'
import type {
  Adapter,
  AdapterFactory,
  AdapterLoader,
  NativeCallback,
  NotifierModule,
} from '../adapters/node-notifier/types'
import { createWindowsAdapter } from '../adapters/windows'

import type {
  NotificationClient,
  NotificationEnvironment,
  NotificationEvent,
  NotificationOptions,
  NotificationStatus,
  NotifierOptions,
} from './types'

/** 与 package.json 中固定的 node-notifier@12.1.0 engines 保持一致，仅约束通知功能。 */
export const notificationNodeRange = '^22.22.2 || ^24.15.0 || >=26.0.0'

export function supportsNotifierNode(version = process.versions.node) {
  return satisfies(version, notificationNodeRange)
}

type DiagnosticCode = NotificationStatus['code']
/** 管理当前实例创建的通知、平台适配器及失效回调，不处理调用方业务。 */
export class Notifier implements NotificationClient {
  readonly supported: boolean
  private adapter?: Adapter
  private initializing?: Promise<void>
  private readonly ids = new Map<
    string,
    { nativeId: number; timer?: ReturnType<typeof setTimeout> }
  >()
  private stopped = false
  private code: DiagnosticCode = 'UNKNOWN'
  private retryAt?: number
  private failures = 0
  private environment?: NotificationEnvironment

  constructor(
    private readonly options: NotifierOptions = {},
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly nodeVersion = process.versions.node,
    private readonly loader: AdapterLoader = async () => {
      // 可选依赖可能未安装，动态加载失败由 SDK 诊断，不影响调用方启动及编译。
      const moduleName = 'node-notifier'
      const lib = (await import(moduleName)) as NotifierModule
      const packageRoot = path.dirname(require.resolve('node-notifier/package.json'))
      return () =>
        this.platform === 'win32'
          ? createWindowsAdapter(lib, packageRoot, this.options)
          : createMacAdapter(lib, packageRoot, this.options)
    },
  ) {
    this.supported = platform === 'win32' || platform === 'darwin'
  }

  getStatus(): NotificationStatus {
    const code = this.stopped
      ? 'STOPPED'
      : !this.supported
        ? 'UNSUPPORTED_PLATFORM'
        : !supportsNotifierNode(this.nodeVersion)
          ? 'UNSUPPORTED_NODE_VERSION'
          : this.code === 'AVAILABLE' && this.environment?.desktopSession === 'unavailable'
            ? 'DESKTOP_SESSION_UNAVAILABLE'
            : this.code === 'AVAILABLE' && this.environment?.permission === 'denied'
              ? 'PERMISSION_DENIED'
              : this.code
    return {
      code,
      platform: this.platform,
      arch: process.arch,
      nodeVersion: this.nodeVersion,
      nodeRange: notificationNodeRange,
      branding: this.adapter?.branding ?? 'unverified',
      componentReady: !this.stopped && this.code === 'AVAILABLE' && !!this.adapter,
      environment: this.environment ?? {
        permission: this.platform === 'darwin' || !this.supported ? 'unsupported' : 'unknown',
        desktopSession: this.supported ? 'unknown' : 'unsupported',
      },
      ...(this.retryAt && !this.stopped ? { retryAt: this.retryAt } : {}),
    }
  }

  available() {
    return this.getStatus().code === 'AVAILABLE'
  }

  private failure(code: DiagnosticCode) {
    if (this.stopped) return
    this.code = code
    this.failures += 1
    this.retryAt = Date.now() + Math.min(60000, 5000 * 2 ** Math.min(this.failures - 1, 4))
  }

  refresh(): Promise<void> {
    if (this.initializing) return this.initializing
    if (this.stopped || !this.supported || !supportsNotifierNode(this.nodeVersion))
      return Promise.resolve()
    // 配置了品牌且身份降级时，可重新检测以修复身份；无品牌配置不触发重建。
    this.initializing = this.prepare().finally(() => {
      this.initializing = undefined
    })
    return this.initializing
  }

  private async prepare() {
    // 正常适配器只刷新系统诊断；失败或品牌降级且无活动通知时才重新创建。
    if (
      !this.adapter ||
      this.code !== 'AVAILABLE' ||
      (!!this.options.brand &&
        (this.platform === 'darwin' || (this.platform === 'win32' && process.arch === 'x64')) &&
        this.adapter.branding === 'default' &&
        !this.ids.size)
    ) {
      await this.initialize()
    }
    const adapter = this.adapter
    if (this.stopped || this.code !== 'AVAILABLE' || !adapter) return
    let environment: NotificationEnvironment | undefined
    try {
      environment = await adapter.inspectEnvironment?.()
    } catch {
      environment = { permission: 'unknown', desktopSession: 'unknown', checkedAt: Date.now() }
    }
    if (this.stopped || this.adapter !== adapter) return
    this.environment = environment
    if (this.code === 'AVAILABLE') {
      this.retryAt =
        environment?.permission === 'denied' || environment?.desktopSession === 'unavailable'
          ? Date.now() + 60000
          : undefined
    }
  }

  private async initialize() {
    let factory: AdapterFactory
    try {
      factory = await this.loader()
    } catch {
      this.failure('PROVIDER_LOAD_FAILED')
      return
    }
    if (this.stopped) return
    try {
      const adapter = await factory()
      if (this.stopped) return
      // 旧通知必须撤回，否则其回调将无法再被原适配器处理。
      if (this.adapter && this.adapter !== adapter) {
        for (const key of this.ids.keys()) this.remove(key)
      }
      this.adapter = adapter
      this.environment = undefined
      this.code = 'AVAILABLE'
      this.retryAt = undefined
    } catch {
      this.failure('PROVIDER_INIT_FAILED')
    }
  }

  /** 发送通知并将明确的原生事件回传给调用者；过期、撤回或替换后的回调无效。 */
  notify(message: NotificationOptions, callback: (event: NotificationEvent) => void = () => {}) {
    const adapter = this.adapter
    if (!this.available() || !adapter) {
      callback({ type: 'error', code: this.getStatus().code })
      return
    }
    const expiresAt = message.expiresAt ?? Date.now() + 60000
    if (expiresAt <= Date.now()) {
      callback({ type: 'timeout' })
      return
    }
    const buttons = message.buttons ?? []
    // 原生组件按标签回传按钮；重复标签会造成业务 ID 歧义，不能发送。
    const labels = buttons.map((button) =>
      this.platform === 'win32' ? button.label.trim().toLowerCase() : button.label.trim(),
    )
    if (
      new Set(buttons.map((button) => button.id)).size !== buttons.length ||
      new Set(labels).size !== buttons.length ||
      buttons.some(
        (button, index) =>
          !button.id.trim() ||
          !labels[index] ||
          (this.platform === 'win32' ? /[;=]/.test(button.label) : button.label.includes(',')),
      )
    ) {
      throw Error('INVALID_NOTIFICATION_BUTTONS')
    }
    this.remove(message.id)
    // 当前实例内的原生 ID 必须唯一，防止撤回其他活动通知。
    let id = randomInt(1, 2147483647)
    while ([...this.ids.values()].some((record) => record.nativeId === id))
      id = randomInt(1, 2147483647)
    const record: { nativeId: number; timer?: ReturnType<typeof setTimeout> } = { nativeId: id }
    this.ids.set(message.id, record)
    const options = {
      title: message.title,
      message: message.body,
      sound: message.sound ?? false,
      ...(message.icon ? { icon: message.icon } : {}),
      ...(buttons.length ? { actions: buttons.map((button) => button.label) } : {}),
      ...(this.platform === 'win32'
        ? { id, duration: message.duration ?? 'long' }
        : {
            group: message.id,
            timeout: Math.max(
              1,
              Math.min(
                message.duration === 'short' ? 5 : Infinity,
                Math.ceil((expiresAt - Date.now()) / 1000),
              ),
            ),
          }),
    }
    let settled = false
    const log = this.options.logger
    if (buttons.length)
      log?.('info', 'notification.actions_sent', {
        notificationId: message.id,
        platform: this.platform,
        branding: adapter.branding,
        actions: buttons.map((button) => button.id),
        expiresAt,
      })
    record.timer = setTimeout(
      () => {
        if (this.ids.get(message.id) !== record) return
        this.remove(message.id)
        if (!settled) callback({ type: 'timeout' })
      },
      Math.max(0, expiresAt - Date.now()),
    )
    record.timer.unref()
    const done: NativeCallback = (error, response, metadata) => {
      if (
        settled ||
        this.stopped ||
        this.ids.get(message.id) !== record ||
        this.adapter !== adapter ||
        expiresAt <= Date.now()
      ) {
        if (buttons.length)
          log?.('debug', 'notification.callback_ignored', {
            notificationId: message.id,
            code: 'STALE_CALLBACK',
          })
        return
      }
      if (error) {
        settled = true
        log?.('warn', 'notification.native_callback_failed', {
          notificationId: message.id,
          platform: this.platform,
          error: error instanceof Error ? error.name : typeof error,
          response: callbackValue(response),
        })
        this.failure('NOTIFICATION_SEND_FAILED')
        this.remove(message.id)
        callback({ type: 'error', code: 'NOTIFICATION_SEND_FAILED' })
        return
      }
      if (this.available()) this.failures = 0
      const event = decodeEvent(this.platform, response, metadata, buttons)
      if (buttons.length)
        log?.('info', 'notification.callback_received', {
          notificationId: message.id,
          platform: this.platform,
          response: callbackValue(response),
          activationType: callbackValue(metadata?.activationType),
          activationValue: callbackValue(metadata?.activationValue),
          nativeAction: callbackValue(metadata?.action),
          nativeButton: callbackValue(metadata?.button),
          metadataKeys: metadata ? Object.keys(metadata).slice(0, 12) : [],
          actions: buttons.map((button) => button.id),
          status: event.type === 'action' ? event.actionId : event.type,
        })
      // 空回调不能推断动作。持久化 Windows 管道内部处理横幅超时，
      // 只有真正终止的事件才到达这里；终止后及时撤回带按钮通知，
      // 不留下仍可点击但无法处理的旧按钮；普通消息保留原有展示时效。
      if (event.type !== 'unknown') {
        settled = true
        if (buttons.length) this.remove(message.id)
      }
      callback(event)
    }
    try {
      adapter.notify(options, done)
    } catch (error) {
      done(error, undefined)
    }
  }

  /** 仅撤回当前实例对应 ID 的通知，并使其回调立即失效。 */
  remove(key: string) {
    const record = this.ids.get(key)
    this.ids.delete(key)
    if (!record) return
    if (record.timer) clearTimeout(record.timer)
    try {
      this.adapter?.notify({ remove: this.platform === 'win32' ? record.nativeId : key }, () => {})
    } catch {
      // 撤回失败不能恢复旧回调。
    }
  }

  dispose() {
    this.stopped = true
    for (const key of this.ids.keys()) this.remove(key)
    // 不清理其他进程或应用的通知。
    this.adapter = undefined
  }
}
