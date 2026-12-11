import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'

import sharp from 'sharp'

import {
  DEFAULT_SETTINGS,
  FILE_THUMBNAIL_MAX_EDGE,
  type RuntimeSettings,
  ToolInputs,
  type ToolOutput,
} from '@rcm/protocol'

import {
  decodeUtf8,
  detectFileMimeType,
  hashFileBytes,
  readFileBytes,
  readFileChunks,
} from '../../../workspace/filesystem/io'
import { resolveContentPath } from '../../../workspace/filesystem/path-safety'
import type { LocalWorkspace } from '../../../workspace/state'
import type { OperationHandler } from '../../operation'
import { filePathApproval } from '../approval/context'
import { type FileTransferContext, transferUrl } from '../core/transfer'

import { statWorkspaceFile } from './stat'

/**
 * 读取 UTF-8 正文，或分块传输原文件及媒体预览所需的字节。
 * @param w 已获访问授权的工作区。
 * @param relative 文件的工作区相对路径。
 * @param encoding UTF-8 文本或 HTTP 字节流。
 * @param transfer 原文件传输的单次设备凭证。
 * @param context 当前设备连接及中断信号。
 * @param mediaPreview 为媒体卡片读取文件，超过预览上限的图片在本机转换为缩略图。
 * @returns 传输内容的大小、MIME 和 SHA-256；缩略图另外标明原图大小。
 */
export async function readWorkspaceFile(
  w: LocalWorkspace,
  relative: string,
  encoding: ToolOutput<'file.read'>['encoding'],
  transfer?: { id: string; key: string },
  context?: FileTransferContext,
  mediaPreview?: true,
  settings: RuntimeSettings = DEFAULT_SETTINGS,
): Promise<ToolOutput<'file.read'>> {
  if (encoding === 'utf8') {
    const bytes = await readFileBytes(w, relative, settings.fileTextLimitBytes)
    return {
      content: decodeUtf8(bytes),
      encoding,
      mimeType: 'text/plain',
      size: bytes.length,
      sha256: hashFileBytes(bytes),
    }
  }
  if (!transfer || !context) throw Error('INVALID_TOOL_ARGUMENTS')
  const largePreview =
    mediaPreview &&
    ((await statWorkspaceFile(w, relative)).size ?? 0) > settings.filePreviewLimitBytes
  // 小媒体限制原文件字节数，大图按原文件上限读取后再限制缩略图字节数。
  const limit =
    mediaPreview && !largePreview ? settings.filePreviewLimitBytes : settings.fileBinaryLimitBytes
  const chunks = readFileChunks(w, relative, limit)
  const hash = createHash('sha256')
  let size = 0
  let readError: unknown
  const first = await chunks.next()
  let mimeType = detectFileMimeType(first.done ? Buffer.alloc(0) : first.value)
  let thumbnail: Buffer | undefined
  let originalSize: number | undefined
  if (mediaPreview) {
    try {
      if (!/^(image|audio|video)\//.test(mimeType)) throw Error('FILE_PREVIEW_UNSUPPORTED')
      if (largePreview) {
        if (!mimeType.startsWith('image/')) throw Error('FILE_TOO_LARGE')
        // 仅图片才解码缩放，限制像素数，动画取首帧。原文件不会写入预览目录。
        const parts: Buffer[] = []
        for (let chunk = first; !chunk.done; chunk = await chunks.next()) {
          context.signal.throwIfAborted()
          parts.push(chunk.value)
        }
        const source = Buffer.concat(parts)
        originalSize = source.length
        try {
          thumbnail = await sharp(source, { limitInputPixels: 40_000_000 })
            .autoOrient()
            .resize(FILE_THUMBNAIL_MAX_EDGE, FILE_THUMBNAIL_MAX_EDGE, {
              fit: 'inside',
              withoutEnlargement: true,
            })
            .webp({ quality: 75 })
            .toBuffer()
        } catch {
          throw Error('FILE_PREVIEW_UNSUPPORTED')
        }
        if (thumbnail.length > settings.filePreviewLimitBytes) throw Error('FILE_TOO_LARGE')
        mimeType = 'image/webp'
      }
    } finally {
      if (largePreview || !/^(image|audio|video)\//.test(mimeType)) await chunks.return(undefined)
    }
  }
  async function* body() {
    try {
      if (thumbnail) {
        hash.update(thumbnail)
        size = thumbnail.length
        yield thumbnail
        return
      }
      for (let chunk = first; !chunk.done; chunk = await chunks.next()) {
        hash.update(chunk.value)
        size += chunk.value.length
        yield chunk.value
      }
    } catch (error) {
      readError = error
      throw error
    } finally {
      await chunks.return(undefined)
    }
  }
  const stream = Readable.from(body(), { objectMode: false })
  try {
    const options: RequestInit & { duplex: 'half' } = {
      method: 'PUT',
      headers: {
        Authorization: 'Bearer ' + transfer.key,
        'Content-Type': 'application/octet-stream',
      },
      body: stream as unknown as RequestInit['body'],
      duplex: 'half',
      redirect: 'error',
      signal: context.signal,
    }
    const response = await fetch(transferUrl(context.gateway, transfer.id), options)
    if (!response.ok) {
      await response.body?.cancel()
      throw Error('FILE_TRANSFER_FAILED')
    }
    return { encoding, mimeType, size, sha256: hash.digest('hex'), originalSize }
  } catch (error) {
    throw readError ?? error
  } finally {
    stream.destroy()
    await chunks.return(undefined)
  }
}

export const fileReadOperation = {
  async validate(w, raw) {
    const p = ToolInputs['file.read'].parse(raw)
    if (p.encoding !== 'utf8' && !p.transfer) throw Error('INVALID_TOOL_ARGUMENTS')
    await resolveContentPath(w, p.path)
  },
  approval(w, raw) {
    const p = ToolInputs['file.read'].parse(raw)
    return filePathApproval(w, p.path, p.mediaPreview ? '预览文件内容' : '读取文件内容')
  },
  execute(w, raw, settings, { fileTransfer }) {
    const p = ToolInputs['file.read'].parse(raw)
    return readWorkspaceFile(
      w,
      p.path,
      p.encoding,
      p.transfer,
      fileTransfer,
      p.mediaPreview,
      settings,
    )
  },
} satisfies OperationHandler
