import type { NotificationDiagnostic } from '@rcm/protocol'

export type NotificationAction = '批准' | '拒绝' | '查看详情' | '查看并审批'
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
