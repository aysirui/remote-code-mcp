import { Readable } from 'node:stream'

import { DEFAULT_SETTINGS, type RuntimeSettings, ToolInputs, type ToolOutput } from '@rcm/protocol'

import { writeFileStream } from '../../../workspace/filesystem/io'
import { resolveWriteTarget } from '../../../workspace/filesystem/path-safety'
import type { LocalWorkspace } from '../../../workspace/state'
import type { OperationHandler } from '../../operation'
import { type FileTransferContext, transferUrl } from '../core/transfer'

/** 将文本字节或 Server 转发的上传流写入临时文件，通过版本校验后发布。 */
export async function writeWorkspaceFile(
  w: LocalWorkspace,
  relative: string,
  content: string | undefined,
  encoding: 'utf8' | 'stream',
  expectedSha256?: string,
  size?: number,
  transfer?: { id: string; key: string },
  context?: FileTransferContext,
  settings: RuntimeSettings = DEFAULT_SETTINGS,
): Promise<ToolOutput<'file.write'>> {
  if (encoding === 'utf8' && content !== undefined) {
    const bytes = Buffer.from(content, 'utf8')
    const sha256 = await writeFileStream(w, relative, [bytes], {
      maxBytes: settings.fileTextLimitBytes,
      size: bytes.length,
      expectedSha256,
    })
    return { path: relative, sha256, written: true }
  }
  if (!transfer || !context) throw Error('INVALID_TOOL_ARGUMENTS')
  const { gateway, signal, assertActive } = context
  const { id, key } = transfer
  // 在旧文件版本校验通过前，保持客户端的上传流未消费。
  async function* source() {
    const response = await fetch(transferUrl(gateway, id), {
      headers: { Authorization: 'Bearer ' + key },
      redirect: 'error',
      signal,
    })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw Error('FILE_TRANSFER_FAILED')
    }
    yield* Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>)
  }
  const sha256 = await writeFileStream(w, relative, source(), {
    maxBytes: settings.fileBinaryLimitBytes,
    size,
    expectedSha256,
    signal,
    assertActive,
  })
  return { path: relative, sha256, written: true }
}

export const fileWriteOperation = {
  async validate(w, raw, settings) {
    const p = ToolInputs['file.write'].parse(raw)
    if (
      p.encoding === 'utf8' &&
      Buffer.byteLength(p.content ?? '', 'utf8') > settings.fileTextLimitBytes
    )
      throw Error('FILE_TOO_LARGE')
    if (p.size !== undefined && p.size > settings.fileBinaryLimitBytes)
      throw Error('FILE_TOO_LARGE')
    if (p.encoding === 'stream' && !p.transfer) throw Error('INVALID_TOOL_ARGUMENTS')
    await resolveWriteTarget(w, p.path)
  },
  approval(_w, raw) {
    const p = ToolInputs['file.write'].parse(raw)
    // 只有审批通过后才消费附件流，通知不包含文件正文。
    if (p.encoding === 'stream') {
      const bytes = p.size ?? 0
      const preview = p.size === undefined ? '保存附件（受工作区传输大小限制）' : '写入二进制文件'
      return {
        path: p.path,
        bytes,
        preview,
        externalDetails:
          p.size === undefined
            ? '路径：' + p.path + '\n' + preview
            : '路径：' + p.path + '\n写入大小：' + bytes + ' 字节（二进制）',
      }
    }
    const content = p.content!
    const bytes = Buffer.byteLength(content, 'utf8')
    return {
      path: p.path,
      bytes,
      preview: content.slice(0, 2000),
      truncated: content.length > 2000,
      externalDetails: '路径：' + p.path + '\n写入大小：' + bytes + ' 字节（正文仅本机可见）',
    }
  },
  execute(w, raw, settings, { fileTransfer }) {
    const p = ToolInputs['file.write'].parse(raw)
    return writeWorkspaceFile(
      w,
      p.path,
      p.content,
      p.encoding,
      p.expectedSha256,
      p.size,
      p.transfer,
      fileTransfer,
      settings,
    )
  },
} satisfies OperationHandler
