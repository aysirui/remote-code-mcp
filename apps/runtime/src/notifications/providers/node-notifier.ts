import { randomInt } from 'node:crypto'

import type { NativeMessage, NativeProvider, NotificationAction } from './types'

/** 仅在支持的 Node 版本及桌面平台加载原生依赖；不影响无桌面 Runtime。 */
export function supportsNotifierNode(version = process.versions.node) {
  const [major, minor, patch] = version.split('.').map(Number)
  return (
    major >= 26 ||
    (major === 24 && minor >= 15) ||
    (major === 22 && (minor > 22 || (minor === 22 && patch >= 2)))
  )
}

type NativeCallback = (
  error: unknown,
  response: unknown,
  metadata?: { activationType?: string; activationValue?: string },
) => void
type Adapter = {
  notify(options: Record<string, unknown>, callback: NativeCallback): unknown
  clearAll?(): void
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

export class NodeNotifierProvider implements NativeProvider {
  readonly supported = process.platform === 'win32' || process.platform === 'darwin'
  private adapter?: Promise<Adapter>
  private readonly ids = new Map<string, number>()
  private stopped = false
  private failed = false

  available() {
    return this.supported && supportsNotifierNode() && !this.stopped && !this.failed
  }

  private load() {
    return (this.adapter ??= import('node-notifier').then(
      (lib) =>
        (process.platform === 'win32'
          ? new lib.WindowsToaster({ withFallback: false })
          : new lib.NotificationCenter({ withFallback: false })) as unknown as Adapter,
    ))
  }

  notify(
    message: NativeMessage,
    callback: (action?: NotificationAction, failed?: boolean) => void,
  ) {
    if (!this.available()) {
      callback(undefined, true)
      return
    }
    const id = randomInt(1, 2147483647)
    this.ids.set(message.id, id)
    void this.load()
      .then((adapter) => {
        if (this.stopped || this.ids.get(message.id) !== id) return
        const options = {
          title: message.title,
          message: message.body,
          sound: message.sound,
          ...(message.actions?.length ? { actions: message.actions } : {}),
          ...(process.platform === 'win32'
            ? { id, duration: 'long' }
            : {
                group: message.id,
                timeout: Math.max(
                  1,
                  Math.ceil(((message.expiresAt ?? Date.now() + 10000) - Date.now()) / 1000),
                ),
              }),
        }
        adapter.notify(options, (error, response, metadata) => {
          if (this.stopped || this.ids.get(message.id) !== id) return
          if (error) {
            this.failed = true
            callback(undefined, true)
          } else callback(decodeAction(process.platform, response, metadata, message.actions ?? []))
        })
      })
      .catch(() => {
        if (this.ids.get(message.id) !== id) return
        this.failed = true
        callback(undefined, true)
      })
  }

  remove(key: string) {
    const id = this.ids.get(key)
    this.ids.delete(key)
    if (id === undefined) return
    void this.adapter
      ?.then((adapter) => {
        adapter.notify({ remove: process.platform === 'win32' ? id : key }, () => {})
      })
      .catch(() => {})
  }

  dispose() {
    this.stopped = true
    for (const key of this.ids.keys()) this.remove(key)
    void this.adapter?.then((adapter) => adapter.clearAll?.()).catch(() => {})
  }
}
