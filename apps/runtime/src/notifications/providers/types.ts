import type { NotificationDiagnostic } from '@rcm/protocol'

/** 通知业务动作与平台文案无关。 */
export type NotificationAction = 'approve' | 'deny' | 'review'
export interface NativeMessage {
  id: string
  title: string
  body: string
  sound: boolean
  actions?: NotificationAction[]
  expiresAt?: number
}
export interface NativeProvider {
  supported: boolean
  available(): boolean
  /** 适配器重新创建时变化，用于使旧测试证据失效。 */
  generation?(): number
  diagnostic(): NotificationDiagnostic
  /** 尝试使适配器就绪；不保证系统实际展示通知，结果通过 diagnostic() 查询。 */
  ensureReady(): Promise<void>
  notify(
    message: NativeMessage,
    callback: (action?: NotificationAction, failed?: boolean) => void,
  ): void
  remove(id: string): void
  dispose(): void
}
