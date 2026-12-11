import type { NotificationEnvironment, NotificationStatus } from '../../core/types'

export type NativeCallback = (
  error: unknown,
  response: unknown,
  metadata?: {
    activationType?: string
    activationValue?: string
    /** SnoreToast 原始事件及按钮名称，node-notifier 在 Windows 上会一并返回。 */
    action?: string
    button?: string
  },
) => void
export type Adapter = {
  notify(options: Record<string, unknown>, callback: NativeCallback): unknown
  branding?: NotificationStatus['branding']
  inspectEnvironment?(): Promise<NotificationEnvironment>
}
export type AdapterFactory = () => Adapter | Promise<Adapter>
export type AdapterLoader = () => Promise<AdapterFactory>
export type NotifierModule = {
  WindowsToaster: new (options: { withFallback: boolean; customPath?: string }) => Adapter
  NotificationCenter: new (options: { withFallback: boolean; customPath?: string }) => Adapter
}
