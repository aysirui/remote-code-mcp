import { randomUUID } from 'node:crypto'
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'

import type { NotifierOptions } from '../../core/types'
import { brandRevision, exists, pngIcon, runHelper } from '../branding'

const helperPath = path.join('Contents', 'MacOS', 'terminal-notifier')

async function plistString(plist: string, key: string, value: string) {
  try {
    await runHelper('/usr/bin/plutil', ['-replace', key, '-string', value, plist])
  } catch {
    await runHelper('/usr/bin/plutil', ['-insert', key, '-string', value, plist])
  }
}

/** 在当前用户目录准备独立的、重新签名的应用副本，不修改 node_modules 中的签名应用。 */
export async function prepareIdentity(
  packageRoot: string,
  brand: NonNullable<NotifierOptions['brand']>,
) {
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,127}$/.test(brand.appId) ||
    !brand.appName.trim() ||
    /[\\/:]/.test(brand.appName) ||
    ['.', '..'].includes(brand.appName)
  )
    throw Error('INVALID_APP_IDENTITY')
  const source = path.join(packageRoot, 'vendor', 'mac.noindex', 'terminal-notifier.app')
  const logo = await brand.logo()
  const revision = brandRevision(
    await readFile(path.join(source, helperPath)),
    logo,
    JSON.stringify(['notifier-macos-v2', brand.appId, brand.appName]),
  )
  const root = brand.directory
  const directory = path.join(root, revision)
  const destination = path.join(directory, brand.appName + '.app')
  const cached = await lstat(destination).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
  if (cached && !cached.isDirectory()) throw Error('MACOS_IDENTITY_CACHE_CONFLICT')
  let repair = false
  if (cached) {
    try {
      if (!(await exists(path.join(destination, helperPath))))
        throw Error('MACOS_IDENTITY_INCOMPLETE')
      await verifyBundle(destination, brand.appId)
    } catch {
      // SDK 缓存中的旧签名或身份失效，准备新副本后替换，不能永久降级。
      repair = true
    }
    if (!repair) {
      await registerBundle(destination)
      return path.join(destination, helperPath)
    }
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
    const backup = destination + '.' + randomUUID() + '.bak'
    if (repair) await rename(destination, backup)
    try {
      await rename(bundle, destination)
    } catch (error) {
      if (repair) {
        await rename(backup, destination)
        throw error
      }
      // 并行初始化可能已创建同一版本的有效缓存。
      if (!(await exists(path.join(destination, helperPath)))) throw error
      await verifyBundle(destination, brand.appId)
    }
    try {
      await verifyBundle(destination, brand.appId)
      await registerBundle(destination)
    } catch (error) {
      if (repair) {
        // 保留原缓存直至新副本完成签名验证及注册。
        await rename(destination, bundle)
        await rename(backup, destination)
      }
      throw error
    }
    if (repair) await rm(backup, { recursive: true, force: true })
    return path.join(destination, helperPath)
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

/** 校验缓存签名及 Bundle Identifier，避免复用错误身份。 */
async function verifyBundle(destination: string, appId: string) {
  await runHelper('/usr/bin/codesign', ['--verify', '--strict', destination])
  const plist = path.join(destination, 'Contents', 'Info.plist')
  const id = (
    await runHelper('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', plist])
  ).trim()
  if (id !== appId) throw Error('MACOS_IDENTITY_MISMATCH')
}

/** 登记已签名的应用副本；失败交给适配器降级，不假设注册成功。 */
async function registerBundle(destination: string) {
  await runHelper(
    '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister',
    ['-f', destination],
  )
}
