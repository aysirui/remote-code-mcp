import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

import { logger, summarizeError } from '../../logger'

import {
  brandRevision,
  exists,
  notificationAppId,
  notificationAppName,
  notificationLogo,
  pngIcon,
  runHelper,
} from './branding'
import { inspectMacEnvironment } from './macos-environment'
import type { Adapter, NotifierModule } from './node-notifier-types'

const helperPath = path.join('Contents', 'MacOS', 'terminal-notifier')

async function plistString(plist: string, key: string, value: string) {
  try {
    await runHelper('/usr/bin/plutil', ['-replace', key, '-string', value, plist])
  } catch {
    await runHelper('/usr/bin/plutil', ['-insert', key, '-string', value, plist])
  }
}

/** 在当前用户目录准备独立的、重新签名的应用副本，不修改 node_modules 中的签名应用。 */
async function prepareMacBundle(packageRoot: string) {
  const source = path.join(packageRoot, 'vendor', 'mac.noindex', 'terminal-notifier.app')
  const logo = await notificationLogo()
  const revision = brandRevision(await readFile(path.join(source, helperPath)), logo)
  const root = path.join(
    homedir(),
    'Library',
    'Application Support',
    'RCM Runtime',
    'Notifications',
  )
  const directory = path.join(root, revision)
  const destination = path.join(directory, notificationAppName + '.app')
  if (await exists(path.join(destination, helperPath))) {
    await runHelper('/usr/bin/codesign', ['--verify', '--strict', destination])
    return path.join(destination, helperPath)
  }
  await mkdir(root, { recursive: true, mode: 0o700 })
  const staging = await mkdtemp(path.join(root, 'build-'))
  try {
    const bundle = path.join(staging, notificationAppName + '.app')
    await cp(source, bundle, { recursive: true })
    const resources = path.join(bundle, 'Contents', 'Resources')
    const plist = path.join(bundle, 'Contents', 'Info.plist')
    await plistString(plist, 'CFBundleIdentifier', notificationAppId)
    await plistString(plist, 'CFBundleName', notificationAppName)
    await plistString(plist, 'CFBundleDisplayName', notificationAppName)
    await plistString(plist, 'CFBundleIconFile', 'RCM.icns')
    for (const entry of await readdir(resources, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.endsWith('.lproj')) {
        const localized = path.join(resources, entry.name, 'InfoPlist.strings')
        if (await exists(localized))
          await writeFile(
            localized,
            'CFBundleName = "RCM Runtime";\nCFBundleDisplayName = "RCM Runtime";\n',
          )
      }
    }
    const iconset = path.join(staging, 'RCM.iconset')
    await mkdir(iconset)
    for (const size of [16, 32, 128, 256, 512]) {
      await writeFile(
        path.join(iconset, 'icon_' + size + 'x' + size + '.png'),
        await pngIcon(logo, size),
      )
      await writeFile(
        path.join(iconset, 'icon_' + size + 'x' + size + '@2x.png'),
        await pngIcon(logo, size * 2),
      )
    }
    await runHelper('/usr/bin/iconutil', [
      '-c',
      'icns',
      iconset,
      '-o',
      path.join(resources, 'RCM.icns'),
    ])
    await runHelper('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', bundle])
    await runHelper('/usr/bin/codesign', ['--verify', '--strict', bundle])
    await mkdir(directory, { recursive: true, mode: 0o700 })
    try {
      await rename(bundle, destination)
    } catch (error) {
      if (!(await exists(path.join(destination, helperPath)))) throw error
      await runHelper('/usr/bin/codesign', ['--verify', '--strict', destination])
    }
    // 只登记应用身份，不启动 App，不触发通知。
    await runHelper(
      '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister',
      ['-f', destination],
    ).catch(() => {})
    return path.join(destination, helperPath)
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

export async function createMacAdapter(lib: NotifierModule, packageRoot: string): Promise<Adapter> {
  let customPath: string | undefined
  try {
    customPath = await prepareMacBundle(packageRoot)
  } catch (error) {
    logger.warn('notification.branding_failed', {
      code: 'MACOS_BRANDING_FAILED',
      error: summarizeError(error),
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
    clearAll: () => adapter.clearAll?.(),
  }
}
