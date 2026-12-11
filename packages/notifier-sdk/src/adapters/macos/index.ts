import type { NotifierOptions } from '../../core/types'
import type { Adapter, NotifierModule } from '../node-notifier/types'

import { inspectMacEnvironment } from './environment'
import { prepareIdentity } from './identity'

/** macOS 适配器仅消费准备好的应用身份，管理通知发送及撤回。 */
export async function createMacAdapter(
  lib: NotifierModule,
  packageRoot: string,
  options: NotifierOptions,
): Promise<Adapter> {
  let customPath: string | undefined
  try {
    if (options.brand) customPath = await prepareIdentity(packageRoot, options.brand)
  } catch (error) {
    options.logger?.('warn', 'notification.branding_failed', {
      code: 'MACOS_BRANDING_FAILED',
      error: error instanceof Error ? error.message : String(error),
    })
  }
  const adapter = new lib.NotificationCenter({
    withFallback: false,
    ...(customPath ? { customPath } : {}),
  })
  return {
    branding: customPath ? 'registered' : 'default',
    inspectEnvironment: () => inspectMacEnvironment(),
    notify: (options, callback) => adapter.notify(options, callback),
  }
}
