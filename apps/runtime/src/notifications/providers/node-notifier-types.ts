import type { NotificationDiagnostic, NotificationEnvironment } from '@rcm/protocol'

export type NativeCallback = (
  error: unknown,
  response: unknown,
  metadata?: { activationType?: string; activationValue?: string },
) => void
export type Adapter = {
  notify(options: Record<string, unknown>, callback: NativeCallback): unknown
  clearAll?(): void
  branding?: NotificationDiagnostic['branding']
  inspectEnvironment?(): Promise<NotificationEnvironment>
}
export type AdapterFactory = () => Adapter | Promise<Adapter>
export type AdapterLoader = () => Promise<AdapterFactory>
export type NotifierModule = {
  WindowsToaster: new (options: { withFallback: boolean; customPath?: string }) => Adapter
  NotificationCenter: new (options: { withFallback: boolean; customPath?: string }) => Adapter
}
