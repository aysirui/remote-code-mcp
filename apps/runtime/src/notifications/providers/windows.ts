import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

import { logger, summarizeError } from '../../logger'

import {
  brandRevision,
  exists,
  notificationAppId,
  notificationAppName,
  notificationLogo,
  roundedPngIcon,
  runHelper,
} from './branding'
import type { Adapter, NotifierModule } from './node-notifier-types'
import { inspectWindowsEnvironment } from './windows-environment'

/** 注册当前用户独立的通知身份，不提升权限、不修改其他应用的快捷方式。 */
async function prepareWindowsBrand(packageRoot: string) {
  const appData = process.env.APPDATA ?? path.join(homedir(), 'AppData', 'Roaming')
  const localData = process.env.LOCALAPPDATA ?? path.join(homedir(), 'AppData', 'Local')
  const directory = path.join(localData, 'RCM Runtime', 'Notifications')
  const helper = path.join(
    packageRoot,
    'vendor',
    'snoreToast',
    process.arch === 'ia32' ? 'snoretoast-x86.exe' : 'snoretoast-x64.exe',
  )
  const logo = await notificationLogo()
  const revision = brandRevision(await readFile(helper), logo, 'rcm-windows-rounded-v2')
  await mkdir(directory, { recursive: true })
  const icon = path.join(directory, 'notification-' + revision + '.png')
  if (!(await exists(icon))) await writeFile(icon, await roundedPngIcon(logo, 128))
  // 捆绑的 x86 SnoreToast 不保证自定义身份的交互回调，保留默认身份。
  if (process.arch === 'ia32') return { icon, registered: false }
  const shortcut = path.join(
    appData,
    'Microsoft',
    'Windows',
    'Start Menu',
    'Programs',
    'RCM Runtime.lnk',
  )
  const marker = path.join(directory, 'windows-brand.json')
  const expected = JSON.stringify({ revision, helper, shortcut, icon })
  const system = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')
  const reg = path.join(system, 'reg.exe')
  const key = 'HKCU\\Software\\Classes\\AppUserModelId\\' + notificationAppId
  try {
    const current = await readFile(marker, 'utf8').catch(() => '')
    // 图标版本升级时复用已有快捷方式，只更新 IconUri，避免重复注册。
    let sameShortcut = false
    try {
      const previous = JSON.parse(current) as { helper?: string; shortcut?: string } | null
      sameShortcut = previous?.helper === helper && previous?.shortcut === shortcut
    } catch {
      // 首次初始化或缓存损坏，按正常流程注册。
    }
    let valid = false
    if (sameShortcut && (await exists(shortcut))) {
      // 缓存不是唯一判断依据：用户删除应用注册后，下次初始化可重新登记。
      valid = await Promise.all([
        runHelper(reg, ['query', key, '/v', 'DisplayName']),
        runHelper(reg, ['query', key, '/v', 'IconUri']),
      ]).then(
        () => true,
        () => false,
      )
      if (valid && current === expected) return { icon, registered: true }
    }
    if (!valid) {
      await mkdir(path.dirname(shortcut), { recursive: true })
      // 使用 SnoreToast 自身的注册命令，保留版本匹配的 ToastActivatorCLSID。
      await runHelper(helper, ['-install', shortcut, helper, notificationAppId])
      if (!(await exists(shortcut))) throw Error('NOTIFICATION_SHORTCUT_MISSING')
    }
    await runHelper(reg, [
      'add',
      key,
      '/v',
      'DisplayName',
      '/t',
      'REG_SZ',
      '/d',
      notificationAppName,
      '/f',
    ])
    await runHelper(reg, ['add', key, '/v', 'IconUri', '/t', 'REG_SZ', '/d', icon, '/f'])
    // 应用身份图标由当前用户 AppUserModelId 的 IconUri 提供，不重写快捷方式的 COM 激活属性。
    await writeFile(marker, expected)
    return { icon, registered: true }
  } catch (error) {
    logger.warn('notification.branding_failed', {
      code: 'WINDOWS_BRANDING_FAILED',
      error: summarizeError(error),
    })
    return { icon, registered: false }
  }
}

export function windowsNotificationOptions(
  options: Record<string, unknown>,
  registered: boolean,
  icon?: string,
) {
  // SnoreToast 0.9.1 在 -p 缺省时强制使用内置 Logo，并没有关闭正文图像的选项。
  // 保留 RCM 图标作为兼容方案；不使用透明占位伪装成无图布局。
  return {
    ...options,
    ...(registered ? { appID: notificationAppId } : {}),
    ...(icon && options.remove === undefined ? { icon } : {}),
  }
}

export async function createWindowsAdapter(
  lib: NotifierModule,
  packageRoot: string,
): Promise<Adapter> {
  const adapter = new lib.WindowsToaster({ withFallback: false })
  let brand: { registered: boolean; icon?: string } = { registered: false }
  try {
    brand = await prepareWindowsBrand(packageRoot)
  } catch (error) {
    logger.warn('notification.branding_failed', {
      code: 'WINDOWS_BRANDING_FAILED',
      error: summarizeError(error),
    })
  }
  return {
    branding: brand.registered ? 'registered' : 'default',
    inspectEnvironment: () => inspectWindowsEnvironment(brand.registered),
    notify: (options, callback) =>
      adapter.notify(windowsNotificationOptions(options, brand.registered, brand.icon), callback),
    clearAll: () => adapter.clearAll?.(),
  }
}
