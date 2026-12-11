export type * from './types'
export { Notifier, notificationNodeRange, supportsNotifierNode } from './notifier'
import { Notifier } from './notifier'
import type { NotificationClient, NotifierOptions } from './types'

/** 创建独立系统通知实例，不连接任何应用服务。 */
export function createNotifier(options: NotifierOptions = {}): NotificationClient {
  return new Notifier(options)
}
