import { randomInt } from 'node:crypto'
import path from 'node:path'

import { satisfies } from 'semver'

import type { NotificationDiagnostic, NotificationEnvironment } from '@rcm/protocol'

import { createMacAdapter } from './macos'
import type {
  Adapter,
  AdapterFactory,
  AdapterLoader,
  NativeCallback,
  NotifierModule,
} from './node-notifier-types'
import type { NativeMessage, NativeProvider, NotificationAction } from './types'
import { createWindowsAdapter } from './windows'

/** 与 package.json 中固定的 node-notifier@12.1.0 engines 保持一致，仅约束通知功能。 */
export const notificationNodeRange = '^22.22.2 || ^24.15.0 || >=26.0.0'

export function supportsNotifierNode(version = process.versions.node) {
  return satisfies(version, notificationNodeRange)
}

/** 只接受该条通知实际提供的按钮，关闭、超时、正文点击都不是审批决定。 */
export function decodeAction(
  platform: NodeJS.Platform,
  response: unknown,
  metadata: Parameters<NativeCallback>[2],
  actions: NotificationAction[],
) {
  const value =
    platform === 'darwin'
      ? metadata?.activationType === 'actionClicked'
        ? metadata.activationValue
        : undefined
      : typeof response === 'string'
        ? response
        : undefined
  if (platform === 'win32' && response === 'activate')
    return actions.includes('查看详情') ? '查看详情' : undefined
  if (platform === 'darwin' && metadata?.activationType === 'contentsClicked')
    return actions.includes('查看详情') ? '查看详情' : undefined
  if (
    platform === 'darwin' &&
    metadata?.activationType === 'actionClicked' &&
    !value &&
    actions.length === 1 &&
    actions[0] === '查看详情'
  )
    return actions[0]
  return actions.find((action) => action === value || action.toLowerCase() === value)
}

type DiagnosticCode = NotificationDiagnostic['code']
export class NodeNotifierProvider implements NativeProvider {
  readonly supported: boolean
  private adapter?: Adapter
  private initializing?: Promise<void>
  private readonly ids = new Map<string, number>()
  private stopped = false
  private code: DiagnosticCode = 'UNKNOWN'
  private retryAt?: number
  private failures = 0
  private adapterGeneration = 0
  private environment?: NotificationEnvironment

  generation() {
    return this.adapterGeneration
  }

  constructor(
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly nodeVersion = process.versions.node,
    private readonly loader: AdapterLoader = async () => {
      // 可选依赖可能未安装，动态加载失败由通知服务诊断，不影响 Runtime 启动及编译。
      const moduleName = 'node-notifier'
      const lib = (await import(moduleName)) as NotifierModule
      const packageRoot = path.dirname(require.resolve('node-notifier/package.json'))
      return () =>
        this.platform === 'win32'
          ? createWindowsAdapter(lib, packageRoot)
          : createMacAdapter(lib, packageRoot)
    },
  ) {
    this.supported = platform === 'win32' || platform === 'darwin'
  }

  diagnostic(): NotificationDiagnostic {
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
    return this.diagnostic().code === 'AVAILABLE'
  }

  private failure(code: DiagnosticCode) {
    if (this.stopped) return
    this.code = code
    this.failures += 1
    this.retryAt = Date.now() + Math.min(60000, 5000 * 2 ** Math.min(this.failures - 1, 4))
  }

  ensureReady(): Promise<void> {
    if (this.initializing) return this.initializing
    if (this.stopped || !this.supported || !supportsNotifierNode(this.nodeVersion))
      return Promise.resolve()
    // 品牌降级后可手动重试；仍有通知时保留原适配器，避免丢失审批回调。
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
      (this.adapter.branding === 'default' && !this.ids.size)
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
      if (this.stopped) {
        adapter.clearAll?.()
        return
      }
      // 旧通知必须撤回，否则其回调将无法再被原适配器处理。
      if (this.adapter && this.adapter !== adapter) {
        for (const key of this.ids.keys()) this.remove(key)
      }
      this.adapter = adapter
      this.adapterGeneration += 1
      this.environment = undefined
      this.code = 'AVAILABLE'
      this.retryAt = undefined
    } catch {
      this.failure('PROVIDER_INIT_FAILED')
    }
  }

  notify(
    message: NativeMessage,
    callback: (action?: NotificationAction, failed?: boolean) => void,
  ) {
    const adapter = this.adapter
    if (!this.available() || !adapter) {
      callback(undefined, true)
      return
    }
    const id = randomInt(1, 2147483647)
    this.ids.set(message.id, id)
    const options = {
      title: message.title,
      message: message.body,
      sound: message.sound,
      ...(message.actions?.length ? { actions: message.actions } : {}),
      ...(this.platform === 'win32'
        ? { id, duration: 'long' }
        : {
            group: message.id,
            timeout: Math.max(
              1,
              Math.ceil(((message.expiresAt ?? Date.now() + 10000) - Date.now()) / 1000),
            ),
          }),
    }
    let settled = false
    const done: NativeCallback = (error, response, metadata) => {
      if (settled || this.stopped || this.ids.get(message.id) !== id || this.adapter !== adapter)
        return
      settled = true
      if (error) {
        this.failure('NOTIFICATION_SEND_FAILED')
        callback(undefined, true)
      } else {
        if (this.available()) this.failures = 0
        callback(decodeAction(this.platform, response, metadata, message.actions ?? []))
      }
    }
    try {
      adapter.notify(options, done)
    } catch (error) {
      done(error, undefined)
    }
  }

  remove(key: string) {
    const id = this.ids.get(key)
    this.ids.delete(key)
    if (id === undefined) return
    try {
      this.adapter?.notify({ remove: this.platform === 'win32' ? id : key }, () => {})
    } catch {
      // 撤回失败不能影响审批队列；旧回调已失效。
    }
  }

  dispose() {
    this.stopped = true
    for (const key of this.ids.keys()) this.remove(key)
    // 不清理其他进程或应用的通知。
    this.adapter = undefined
  }
}
