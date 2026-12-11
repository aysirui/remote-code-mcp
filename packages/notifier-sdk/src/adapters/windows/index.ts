import path from 'node:path'

import type { NotifierOptions } from '../../core/types'
import type { Adapter, NotifierModule } from '../node-notifier/types'

import { inspectWindowsEnvironment } from './environment'
import { prepareIdentity, type WindowsIdentity } from './identity'
import { createWindowsInteractions } from './interaction'

/** 通知发送和撤回均使用准备好的同一身份；调用方不能覆盖已验证的身份。 */
export function windowsNotificationOptions(
  options: Record<string, unknown>,
  identity: WindowsIdentity = {},
) {
  const { appID: _appID, appName: _appName, ...nativeOptions } = options
  return {
    ...nativeOptions,
    ...(identity.appId ? { appID: identity.appId } : {}),
    ...(identity.icon && options.remove === undefined && options.icon === undefined
      ? { icon: identity.icon }
      : {}),
  }
}

/** Windows 适配器仅消费准备好的应用身份，注册失败降级至默认身份。 */
export async function createWindowsAdapter(
  lib: NotifierModule,
  packageRoot: string,
  options: NotifierOptions,
): Promise<Adapter> {
  const adapter = new lib.WindowsToaster({ withFallback: false })
  let identity: WindowsIdentity = {}
  try {
    if (options.brand) identity = await prepareIdentity(packageRoot, options.brand, options.logger)
  } catch (error) {
    options.logger?.('warn', 'notification.branding_failed', {
      code: 'WINDOWS_BRANDING_FAILED',
      error: error instanceof Error ? error.message : String(error),
    })
  }
  // 仅已验证注册的 x64 身份启用延迟激活；普通通知和默认/旧版身份仍由 node-notifier 处理。
  const interactions =
    process.arch === 'x64' && identity.appId
      ? createWindowsInteractions(
          path.join(packageRoot, 'vendor', 'snoreToast', 'snoretoast-x64.exe'),
          identity.appId,
          options.logger,
        )
      : undefined
  return {
    branding: identity.appId ? 'registered' : 'default',
    inspectEnvironment: () => inspectWindowsEnvironment(undefined, process.arch, identity.appId),
    notify: (options, callback) => {
      const nativeOptions = windowsNotificationOptions(options, identity)
      if (typeof options.remove === 'number' && interactions?.remove(options.remove)) return
      if (interactions && Array.isArray(options.actions) && options.actions.length) {
        interactions.send(nativeOptions, callback)
        return
      }
      return adapter.notify(nativeOptions, callback)
    },
  }
}
