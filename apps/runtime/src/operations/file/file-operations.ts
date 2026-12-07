import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'

import sharp from 'sharp'

import {
  DEFAULT_SETTINGS,
  FILE_THUMBNAIL_MAX_EDGE,
  type RuntimeSettings,
  type ToolOutput,
} from '@rcm/protocol'

import {
  decodeUtf8,
  detectFileMimeType,
  hashFileBytes,
  readFileBytes,
  readFileChunks,
  writeFileStream,
} from '../../workspace/io'
import {
  assertNotRuntimeData,
  assertSafeRelativePath,
  isSensitive,
  resolveSafe,
} from '../../workspace/path-safety'
import type { LocalWorkspace } from '../../workspace/state'

/** 设备传输仅回连已配对 Server，并在网络或授权失效时终止。 */
export interface FileTransferContext {
  /** 当前已配对 Server 的 HTTP(S) 地址。 */
  gateway: string
  /** 连接关闭或本次请求过期时中止传输。 */
  signal: AbortSignal
  /** 在覆盖目标前校验当前连接和工作区授权。 */
  assertActive: () => void
}

/** 将经校验的传输标识绑定到当前 Server 地址。 */
function transferUrl(gateway: string, id: string): URL {
  return new URL('/mcp/files/' + id + '/device', gateway)
}

/** 查询安全路径的类型与大小，不读取内容；目录省略字节数。 */
export async function statWorkspaceFile(
  w: LocalWorkspace,
  relative: string,
): Promise<ToolOutput<'file.stat'>> {
  const stat = await fs.lstat(await resolveSafe(w, relative, false, 'metadata'))
  if (stat.isDirectory()) return { path: relative, type: 'directory' }
  if (!stat.isFile()) throw Error('NOT_REGULAR_FILE')
  return { path: relative, type: 'file', size: stat.size }
}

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

/**
 * 在已授权工作区内按区分大小写的文本包含规则搜索，返回相对路径、行号和匹配文本。
 * @param w 已通过请求访问权限校验的本机工作区；路径与文件读取仍执行安全检查。
 * @param relative 搜索起点相对于工作区根目录的路径，可为文件或目录。
 * @param query 要匹配的原始文本，不解释为正则表达式。
 * @returns 匹配数量、行长度、路径数量和单文件大小由有效运行配置限制。
 */
export async function searchChecked(
  w: LocalWorkspace,
  relative: string,
  query: string,
  settings: RuntimeSettings = DEFAULT_SETTINGS,
) {
  await resolveSafe(w, relative)
  const matches: Array<{
    /** 匹配文件相对于工作区根目录的路径。 */
    path: string
    /** 从 1 开始的匹配行号。 */
    line: number
    /** 匹配行的前 250 个字符。 */
    text: string
  }> = []
  const visited = new Set<string>()
  let count = 0
  let truncated = false
  let skippedCount = 0
  const warnings = new Map<string, number>()
  function skip(code: string) {
    skippedCount++
    warnings.set(code, (warnings.get(code) ?? 0) + 1)
  }
  /** 遍历工作区相对路径，跳过不允许读取的文件并遵守搜索数量限制。 */
  async function visit(relative: string) {
    if (++count > settings.searchMaxPaths || matches.length >= settings.searchMaxResults) {
      truncated = true
      return
    }
    let current: string
    try {
      current = await resolveSafe(w, relative)
    } catch (error) {
      skip(
        error instanceof Error && error.message === 'HARD_DENY_HARDLINK'
          ? 'HARD_DENY_HARDLINK'
          : 'FILE_SEARCH_SKIPPED',
      )
      return
    }
    if (visited.has(current)) return
    visited.add(current)
    const stat = await fs.lstat(current)
    if (stat.isFile()) {
      let source: string
      try {
        source = decodeUtf8(await readFileBytes(w, relative, settings.searchMaxFileBytes))
      } catch (error) {
        if (error instanceof Error && error.message === 'INVALID_UTF8') return
        skip(
          error instanceof Error && error.message === 'FILE_TOO_LARGE'
            ? 'FILE_TOO_LARGE'
            : 'FILE_SEARCH_SKIPPED',
        )
        return
      }
      for (const [i, line] of source.split('\n').entries()) {
        if (line.includes(query)) {
          if (line.length > settings.searchMaxLineLength) truncated = true
          matches.push({
            path: relative,
            line: i + 1,
            text: line.slice(0, settings.searchMaxLineLength),
          })
        }
        if (matches.length >= settings.searchMaxResults) {
          truncated = true
          break
        }
      }
    } else if (stat.isDirectory()) {
      for (const child of await fs.readdir(current, { withFileTypes: true })) {
        if (isSensitive(child.name) || child.isSymbolicLink()) continue
        await visit(path.posix.join(relative, child.name))
        if (matches.length >= settings.searchMaxResults || count > settings.searchMaxPaths) {
          truncated = true
          break
        }
      }
    }
  }
  await visit(relative)
  return {
    value: matches,
    complete: !truncated && skippedCount === 0,
    truncated,
    skippedCount,
    warnings: [...warnings].map(([code, count]) => ({ code, count })),
  }
}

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

/**
 * 验证新建/移动目标。与 resolveSafe 的区别是允许末端尚不存在或为目录，
 * 但父目录必须存在且所有已存在路径段不得是符号链接。
 */
async function safeDestination(w: LocalWorkspace, requested: string) {
  assertSafeRelativePath(requested)
  if (
    !requested ||
    requested === '.' ||
    requested.includes('\0') ||
    path.isAbsolute(requested) ||
    path.win32.isAbsolute(requested) ||
    requested.includes('\\')
  )
    throw Error('INVALID_PATH')
  const parts = requested.split('/')
  if (parts.some((name) => !name || name === '.' || name === '..' || isSensitive(name)))
    throw Error('INVALID_PATH')
  const root = await fs.realpath(w.root)
  const parent = parts.slice(0, -1).join('/') || '.'
  const parentPath = await resolveSafe(w, parent)
  if (!(await fs.lstat(parentPath)).isDirectory()) throw Error('NOT_DIRECTORY')
  const target = path.join(parentPath, parts[parts.length - 1])
  await assertNotRuntimeData(target)
  if (target === root || !target.startsWith(root + path.sep)) throw Error('OUTSIDE_WORKSPACE')
  return target
}

/** 删除审批阈值：递归删除超过 20 个目录项时，即使策略为 allow 也必须人工确认。 */
export const HIGH_RISK_DELETE_THRESHOLD = DEFAULT_SETTINGS.fileDeleteMaxEntries

/** 递归检查待删除树并生成稳定快照；快照用于审批前后校验资源未发生变化。 */
export async function inspectDeleteTarget(
  target: string,
  settings: RuntimeSettings = DEFAULT_SETTINGS,
) {
  const entries: Array<{
    path: string
    type: string
    dev: number
    ino: number
    size: number
    mtimeMs: number
    ctimeMs: number
    contentHash?: string
  }> = []
  let totalBytes = 0
  async function visit(current: string, relative: string) {
    await assertNotRuntimeData(current)
    if (entries.length >= settings.fileMutationMaxEntries) throw Error('TOO_MANY_ENTRIES')
    const st = await fs.lstat(current)
    if (st.isSymbolicLink()) throw Error('SYMLINK_DENIED')
    if (st.isFile() && st.nlink > 1) throw Error('HARD_DENY_HARDLINK')
    if (st.isDirectory()) {
      entries.push({
        path: relative,
        type: 'directory',
        dev: st.dev,
        ino: st.ino,
        size: st.size,
        mtimeMs: st.mtimeMs,
        ctimeMs: st.ctimeMs,
      })
      const children = (await fs.readdir(current)).sort()
      for (const child of children) {
        if (isSensitive(child)) throw Error('SENSITIVE_PATH_DENIED')
        await visit(path.join(current, child), relative ? relative + '/' + child : child)
      }
      // 遍历期间目录被替换或增删条目时，不生成混合时刻的审批快照。
      const after = await fs.lstat(current)
      if (
        after.isSymbolicLink() ||
        after.dev !== st.dev ||
        after.ino !== st.ino ||
        after.mtimeMs !== st.mtimeMs ||
        after.ctimeMs !== st.ctimeMs ||
        JSON.stringify((await fs.readdir(current)).sort()) !== JSON.stringify(children)
      )
        throw Error('DELETE_TARGET_CHANGED_DURING_APPROVAL')
      return
    }
    if (!st.isFile()) throw Error('UNSUPPORTED_FILE_TYPE')
    // 内容参与快照，防止同长度改写并恢复 mtime 后复用旧审批；限制总读取量。
    totalBytes += st.size
    if (totalBytes > settings.fileDeleteSnapshotLimitBytes) throw Error('DELETE_SNAPSHOT_TOO_LARGE')
    const fd = await fs.open(current, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
    let contentHash: string
    try {
      const opened = await fd.stat()
      if (!opened.isFile() || opened.nlink > 1 || opened.dev !== st.dev || opened.ino !== st.ino)
        throw Error('DELETE_TARGET_CHANGED_DURING_APPROVAL')
      const hash = createHash('sha256')
      const buffer = Buffer.alloc(64 * 1024)
      let readBytes = 0
      for (;;) {
        const { bytesRead } = await fd.read(buffer, 0, buffer.length, null)
        if (!bytesRead) break
        readBytes += bytesRead
        if (readBytes > st.size) throw Error('DELETE_TARGET_CHANGED_DURING_APPROVAL')
        hash.update(buffer.subarray(0, bytesRead))
      }
      const after = await fd.stat()
      const named = await fs.lstat(current)
      if (
        readBytes !== st.size ||
        after.mtimeMs !== st.mtimeMs ||
        after.ctimeMs !== st.ctimeMs ||
        named.dev !== st.dev ||
        named.ino !== st.ino ||
        named.isSymbolicLink() ||
        named.nlink > 1 ||
        after.nlink > 1
      )
        throw Error('DELETE_TARGET_CHANGED_DURING_APPROVAL')
      contentHash = hash.digest('hex')
    } finally {
      await fd.close()
    }
    entries.push({
      path: relative,
      type: 'file',
      dev: st.dev,
      ino: st.ino,
      size: st.size,
      mtimeMs: st.mtimeMs,
      ctimeMs: st.ctimeMs,
      contentHash,
    })
  }
  await visit(target, '')
  const fingerprint = createHash('sha256')
    .update(JSON.stringify({ target: path.resolve(target), entries }))
    .digest('hex')
  // 文件本身计为 1 项；目录只统计其内部子项，避免把容器目录重复计入批量删除数量。
  const entryCount = entries.length - (entries[0]?.type === 'directory' ? 1 : 0)
  // 不从目标父目录推测工作区；根目录由调用方按授权工作区明确拒绝。
  return { entryCount, fingerprint, contentHash: entries[0]?.contentHash }
}

/** 拒绝破坏性操作处理链接、敏感路径、以及超大目录树。 */
async function verifyTree(target: string, maxEntries: number, budget = { count: 0 }) {
  await assertNotRuntimeData(target)
  if (++budget.count > maxEntries) throw Error('TOO_MANY_ENTRIES')
  const st = await fs.lstat(target)
  if (st.isSymbolicLink()) throw Error('SYMLINK_DENIED')
  if (st.isFile() && st.nlink > 1) throw Error('HARD_DENY_HARDLINK')
  if (!st.isDirectory()) {
    if (!st.isFile()) throw Error('UNSUPPORTED_FILE_TYPE')
    return
  }
  for (const child of await fs.readdir(target)) {
    if (isSensitive(child)) throw Error('SENSITIVE_PATH_DENIED')
    await verifyTree(path.join(target, child), maxEntries, budget)
  }
}

/** 创建目录；每级路径均校验，禁止从工作区跳转至绝对路径、链接或敏感目录。 */
export async function mkdirChecked(w: LocalWorkspace, requested: string, recursive: boolean) {
  assertSafeRelativePath(requested)
  if (!recursive) {
    const target = await safeDestination(w, requested)
    await fs.mkdir(target)
    return { path: requested, created: true }
  }
  const parts = requested.split('/')
  if (
    !parts.length ||
    parts.some((x) => !x || x === '.' || x === '..' || isSensitive(x)) ||
    path.isAbsolute(requested) ||
    path.win32.isAbsolute(requested) ||
    requested.includes('\\')
  )
    throw Error('INVALID_PATH')
  let relative = ''
  let created = false
  for (const part of parts) {
    relative = relative ? relative + '/' + part : part
    const target = await safeDestination(w, relative)
    try {
      const st = await fs.lstat(target)
      if (st.isSymbolicLink() || !st.isDirectory()) throw Error('NOT_DIRECTORY')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
      await fs.mkdir(target)
      created = true
    }
  }
  return { path: requested, created }
}

/** 拒绝通过 ./ 或尾随分隔符把整个工作区根目录当成删除/移动目标。 */
function assertMutationSource(requested: string) {
  if (!requested || requested.split('/').some((part) => !part || part === '.' || part === '..'))
    throw Error('INVALID_PATH')
}

/** 同工作区移动文件或目录，不覆盖目标、不支持跨设备拷贝或目录合并。 */
export async function moveChecked(
  w: LocalWorkspace,
  from: string,
  to: string,
  settings: RuntimeSettings = DEFAULT_SETTINGS,
) {
  assertMutationSource(from)
  if (to === '.' || from === to) throw Error('INVALID_MOVE')
  const source = await resolveSafe(w, from)
  if (source === (await fs.realpath(w.root))) throw Error('WORKSPACE_ROOT_PROTECTED')
  const target = await safeDestination(w, to)
  if (target === source || target.startsWith(source + path.sep)) throw Error('INVALID_MOVE')
  await verifyTree(source, settings.fileMutationMaxEntries)
  try {
    await fs.lstat(target)
    throw Error('DESTINATION_EXISTS')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
  await fs.rename(source, target)
  return { from, to, moved: true }
}

/**
 * 删除文件必须提供内容 SHA-256；删除目录默认仅允许空目录。
 * 递归删除超过有效配置的目录项上限时直接拒绝。
 */
export async function deleteChecked(
  w: LocalWorkspace,
  requested: string,
  recursive: boolean,
  expectedSha256?: string,
  expectedResourceHash?: string,
  settings: RuntimeSettings = DEFAULT_SETTINGS,
) {
  assertMutationSource(requested)
  const target = await resolveSafe(w, requested)
  if (target === (await fs.realpath(w.root))) throw Error('WORKSPACE_ROOT_PROTECTED')
  const snapshot = await inspectDeleteTarget(target, settings)
  if (
    recursive &&
    snapshot.entryCount > Math.min(HIGH_RISK_DELETE_THRESHOLD, settings.fileDeleteMaxEntries)
  )
    throw Error('HIGH_RISK_DELETE_DENIED')
  if (expectedResourceHash && snapshot.fingerprint !== expectedResourceHash)
    throw Error('DELETE_TARGET_CHANGED_DURING_APPROVAL')
  const st = await fs.lstat(target)
  if (st.isSymbolicLink()) throw Error('SYMLINK_DENIED')
  if (st.isFile()) {
    if (!expectedSha256) throw Error('EXPECTED_SHA256_REQUIRED')
    // 删除比较原始字节的 SHA-256；复用快照的流式校验，支持 PNG 等二进制文件。
    if (snapshot.contentHash !== expectedSha256) throw Error('FILE_CONFLICT')
    const latest = await inspectDeleteTarget(target, settings)
    if (latest.fingerprint !== snapshot.fingerprint)
      throw Error('DELETE_TARGET_CHANGED_DURING_APPROVAL')
    await fs.unlink(target)
  } else if (st.isDirectory()) {
    if (expectedSha256) throw Error('INVALID_FILE_HASH')
    if (recursive) {
      await verifyTree(target, settings.fileMutationMaxEntries)
      await resolveSafe(w, requested)
      const latest = await inspectDeleteTarget(target, settings)
      if (latest.fingerprint !== snapshot.fingerprint)
        throw Error('DELETE_TARGET_CHANGED_DURING_APPROVAL')
      await fs.rm(target, { recursive: true, force: false })
    } else await fs.rmdir(target)
  } else throw Error('UNSUPPORTED_FILE_TYPE')
  return { path: requested, deleted: true }
}
