import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import type { NotifierOptions } from '../../core/types'
import { brandRevision, exists, pngIcon, runHelper } from '../branding'
import type { Adapter, NotifierModule } from '../node-notifier/types'

import { inspectMacEnvironment } from './environment'

const helperPath = path.join('Contents', 'MacOS', 'terminal-notifier')

async function plistString(plist: string, key: string, value: string) {
  try {
    await runHelper('/usr/bin/plutil', ['-replace', key, '-string', value, plist])
  } catch {
    await runHelper('/usr/bin/plutil', ['-insert', key, '-string', value, plist])
  }
}

/** 在当前用户目录准备独立的、重新签名的应用副本，不修改 node_modules 中的签名应用。 */
async function prepareMacBundle(packageRoot: string, brand: NonNullable<NotifierOptions['brand']>) {
  const source = path.join(packageRoot, 'vendor', 'mac.noindex', 'terminal-notifier.app')
  const logo = await brand.logo()
  const revision = brandRevision(
    await readFile(path.join(source, helperPath)),
    logo,
    JSON.stringify([brand.appId, brand.appName]),
  )
  const root = brand.directory
  const directory = path.join(root, revision)
  const destination = path.join(directory, brand.appName + '.app')
  if (await exists(path.join(destination, helperPath))) {
    await runHelper('/usr/bin/codesign', ['--verify', '--strict', destination])
    return path.join(destination, helperPath)
  }
  await mkdir(root, { recursive: true, mode: 0o700 })
  const staging = await mkdtemp(path.join(root, 'build-'))
  try {
    const bundle = path.join(staging, brand.appName + '.app')
    await cp(source, bundle, { recursive: true })
    const resources = path.join(bundle, 'Contents', 'Resources')
    const plist = path.join(bundle, 'Contents', 'Info.plist')
    await plistString(plist, 'CFBundleIdentifier', brand.appId)
    await plistString(plist, 'CFBundleName', brand.appName)
    await plistString(plist, 'CFBundleDisplayName', brand.appName)
    await plistString(plist, 'CFBundleIconFile', 'Notification.icns')
    for (const entry of await readdir(resources, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.endsWith('.lproj')) {
        const localized = path.join(resources, entry.name, 'InfoPlist.strings')
        if (await exists(localized))
          await writeFile(
            localized,
            'CFBundleName = ' +
              JSON.stringify(brand.appName) +
              ';\nCFBundleDisplayName = ' +
              JSON.stringify(brand.appName) +
              ';\n',
          )
      }
    }
    const iconset = path.join(staging, 'Notification.iconset')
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
      path.join(resources, 'Notification.icns'),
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

export async function createMacAdapter(
  lib: NotifierModule,
  packageRoot: string,
  options: NotifierOptions,
): Promise<Adapter> {
  let customPath: string | undefined
  try {
    if (options.brand) customPath = await prepareMacBundle(packageRoot, options.brand)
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
