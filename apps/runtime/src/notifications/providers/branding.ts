import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import sharp from 'sharp'

export const notificationAppName = 'RCM Runtime'
export const notificationAppId = 'com.aysirui.rcm.runtime'

export async function runHelper(executable: string, args: string[]) {
  const { stdout } = await promisify(execFile)(executable, args, {
    windowsHide: true,
    timeout: 15000,
    maxBuffer: 64 * 1024,
  })
  return stdout
}

export async function exists(filename: string) {
  try {
    return (await stat(filename)).isFile()
  } catch {
    return false
  }
}

/** 复用 Runtime Web 的品牌源图，开发和发布路径均支持。 */
export async function notificationLogo() {
  const candidates = [
    path.resolve(__dirname, '../../../web/public/logo-square.png'),
    path.resolve(__dirname, '../../../web/logo-square.png'),
    path.resolve(__dirname, '../../../dist/web/logo-square.png'),
  ]
  for (const filename of candidates) {
    if (await exists(filename)) return readFile(filename)
  }
  throw Error('NOTIFICATION_LOGO_MISSING')
}

export function brandRevision(helper: Buffer, logo: Buffer, variant = 'rcm-brand-v1') {
  return createHash('sha256').update(variant).update(helper).update(logo).digest('hex').slice(0, 16)
}

export async function pngIcon(logo: Buffer, size: number) {
  return sharp(logo)
    .resize(size, size, { fit: 'contain', background: '#00000000' })
    .png()
    .toBuffer()
}

/** Windows 顶栏使用透明圆角 PNG；保留现有品牌图的比例和内容。 */
export async function roundedPngIcon(logo: Buffer, size: number) {
  const radius = Math.round(size * 0.18)
  const mask = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${radius}" fill="white"/></svg>`,
  )
  return sharp(await pngIcon(logo, size))
    .ensureAlpha()
    .composite([{ input: mask, blend: 'dest-in' }])
    .png()
    .toBuffer()
}
