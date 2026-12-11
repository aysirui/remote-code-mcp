import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import type { NotifierOptions } from '../../core/types'
import { brandRevision, exists, roundedPngIcon } from '../branding'
import type { Adapter, NotifierModule } from '../node-notifier/types'

import { inspectWindowsEnvironment } from './environment'

/** 只生成 应用正文图标，不注册自定义应用身份或修改第三方快捷方式和注册表。 */
async function prepareWindowsIcon(
  packageRoot: string,
  brand: NonNullable<NotifierOptions['brand']>,
) {
  const directory = brand.directory
  const helper = path.join(
    packageRoot,
    'vendor',
    'snoreToast',
    process.arch === 'x64' ? 'snoretoast-x64.exe' : 'snoretoast-x86.exe',
  )
  const logo = await brand.logo()
  const revision = brandRevision(await readFile(helper), logo, 'notifier-windows-rounded-v2')
  await mkdir(directory, { recursive: true })
  const icon = path.join(directory, 'notification-' + revision + '.png')
  if (!(await exists(icon))) await writeFile(icon, await roundedPngIcon(logo, 128))
  return icon
}

/** 发送和撤回均使用 SnoreToast 默认身份；显式指定正文图标以保留 应用品牌。 */
export function windowsNotificationOptions(options: Record<string, unknown>, icon?: string) {
  // 实际 Windows 对照测试中，自定义 AppUserModelID 不返回命名管道按钮数据；
  // 默认身份返回完整回调。因此不再向 WindowsToaster 传入自定义 appID/appName。
  const { appID: _appID, appName: _appName, ...nativeOptions } = options
  return {
    ...nativeOptions,
    ...(icon && options.remove === undefined && options.icon === undefined ? { icon } : {}),
  }
}

/**
 * 复用 node-notifier 管理原生通知、命名管道和回调。
 * Windows 固定使用已验证的默认应用身份，不以品牌定制牺牲按钮交互能力。
 */
export async function createWindowsAdapter(
  lib: NotifierModule,
  packageRoot: string,
  options: NotifierOptions,
): Promise<Adapter> {
  const adapter = new lib.WindowsToaster({ withFallback: false })
  let icon: string | undefined
  try {
    if (options.brand) icon = await prepareWindowsIcon(packageRoot, options.brand)
  } catch (error) {
    options.logger?.('warn', 'notification.branding_failed', {
      code: 'WINDOWS_ICON_FAILED',
      error: error instanceof Error ? error.message : String(error),
    })
  }
  return {
    branding: 'default',
    inspectEnvironment: () => inspectWindowsEnvironment(),
    notify: (options, callback) =>
      adapter.notify(windowsNotificationOptions(options, icon), callback),
  }
}
