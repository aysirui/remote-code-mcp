export type NotificationAction = '批准' | '拒绝' | '查看详情'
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
  notify(
    message: NativeMessage,
    callback: (action?: NotificationAction, failed?: boolean) => void,
  ): void
  remove(id: string): void
  dispose(): void
}
