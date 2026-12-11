import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { promisify } from 'node:util'

import sharp from 'sharp'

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

/** 根据组件、图标与品牌配置生成缓存版本。 */
export function brandRevision(helper: Buffer, logo: Buffer, variant = 'notifier-brand-v1') {
  return createHash('sha256').update(variant).update(helper).update(logo).digest('hex').slice(0, 16)
}

export async function pngIcon(logo: Buffer, size: number) {
  return sharp(logo)
    .resize(size, size, { fit: 'contain', background: '#00000000' })
    .png()
    .toBuffer()
}

/** Windows 正文使用透明圆角 PNG；保留现有品牌图的比例和内容。 */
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
