import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { Readable, Transform, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { Logger, UnauthorizedException } from '@nestjs/common'

import type { Request, Response } from 'express'

import { DEFAULT_SETTINGS, type RuntimeSettings, ToolOutputs } from '@rcm/protocol'

import { DeviceRpcError } from './device-rpc-pending'

/** 一次性地址绑定传输方向和签发授权，短期记录只存放在 Server 内存。 */
type TransferRequest = {
  /** 设备控制消息执行原先授权的 File 操作，审批仍由 Runtime 决定。 */
  run: (transfer: { id: string; key: string }) => Promise<unknown>
  /** 领取地址时复查签发地址使用的 OAuth 授权。 */
  authorizeTransfer: () => Promise<void>
} & (
  | { method: 'GET' }
  | {
      method: 'PUT'
      /** 待上传文件的精确字节数。 */
      size: number
    }
)

type Ticket = TransferRequest & {
  /** 尚未消费的地址过期时间，Unix 毫秒。 */
  expiresAt: number
  settings: RuntimeSettings
}

/** Server 根据两端消费速度中继字节，并独立校验已传输的大小和摘要。 */
interface Bridge {
  /** 仅由已认证设备的控制消息交付。 */
  key: string
  /** 传输最多允许的原始字节数。 */
  limit: number
  exactSize?: boolean
  /** 客户端上传来源，或下载与预览目的地。 */
  fromClient?: Readable
  toClient?: Writable
  /** 设备只能连接一次；中断立即停止管道。 */
  claimed: boolean
  controller: AbortController
  signal: AbortSignal
  receipt?: { size: number; sha256: string }
}

const OCTET_STREAM = 'application/octet-stream'

/** 管理一次性文件地址、设备凭证及受限流式中继，文件正文不落到 Server 磁盘。 */
export class FileTransfers {
  private readonly logger = new Logger(FileTransfers.name)
  private readonly tickets = new Map<string, Ticket>()
  private readonly bridges = new Map<string, Bridge>()

  /** Server 关闭时撤回待领取地址并中止本机仍在进行的文件流。 */
  close() {
    this.tickets.clear()
    for (const bridge of this.bridges.values()) bridge.controller.abort()
  }

  /** 创建一次性传输凭据，调用方须先检查工作区归属和权限。 */
  prepare(input: TransferRequest, publicUrl: string, settings: RuntimeSettings = DEFAULT_SETTINGS) {
    const now = Date.now()
    for (const [id, ticket] of this.tickets) {
      if (ticket.expiresAt <= now) this.tickets.delete(id)
    }
    if (this.tickets.size >= 256) throw new DeviceRpcError('FILE_TRANSFER_BUSY')
    const id = randomUUID()
    const expiresAt = now + settings.fileTransferTtlMs
    this.tickets.set(id, { ...input, expiresAt, settings })
    // 地址中的 id 本身是领取凭证，不得输出到日志。
    this.logger.log({
      event: 'file.transfer.prepared',
      method: input.method,
      ttlMs: settings.fileTransferTtlMs,
      size: input.method === 'PUT' ? input.size : undefined,
    })
    return { url: new URL('/mcp/files/' + id, publicUrl).href, method: input.method, expiresAt }
  }

  /** 按一次性地址及绑定的 HTTP 方法领取，复查签发授权后流式传输原始字节。 */
  async client(id: string, req: Request, res: Response) {
    res.set('Cache-Control', 'no-store')
    const ticket = this.tickets.get(id)
    if (!ticket || ticket.expiresAt <= Date.now()) {
      this.logger.warn({ event: 'file.transfer.rejected', errorCode: 'FILE_TRANSFER_NOT_FOUND' })
      res.status(404).json({ error: 'FILE_TRANSFER_NOT_FOUND' })
      return
    }
    if (req.method !== ticket.method) {
      this.logger.warn({ event: 'file.transfer.rejected', errorCode: 'METHOD_NOT_ALLOWED' })
      res.set('Allow', ticket.method).status(405).end()
      return
    }
    const uploading = ticket.method === 'PUT'
    if (uploading) {
      const length = req.headers['content-length']
      if (length !== undefined && Number(length) !== ticket.size) {
        this.logger.warn({ event: 'file.transfer.rejected', errorCode: 'FILE_SIZE_MISMATCH' })
        res.status(400).json({ error: 'FILE_SIZE_MISMATCH' })
        return
      }
    } else {
      res.set({ 'Content-Type': OCTET_STREAM, 'Content-Disposition': 'attachment' })
      if (req.httpVersion === '1.1') res.set('Trailer', 'X-Content-SHA256')
    }
    // 在异步复查前消费地址，确保并发请求最多只有一个能进入设备中继。
    this.tickets.delete(id)
    const controller = new AbortController()
    res.once('close', () => controller.abort())
    try {
      await ticket.authorizeTransfer()
      const { data, receipt } = await this.relay(
        id,
        ticket.run,
        controller,
        uploading
          ? { fromClient: req, limit: ticket.size, exactSize: true }
          : { toClient: res, limit: ticket.settings.fileBinaryLimitBytes },
        ticket.settings,
      )
      if (uploading) {
        const result = ToolOutputs['file.write'].parse(data)
        if (result.sha256 !== receipt.sha256 || receipt.size !== ticket.size)
          throw new DeviceRpcError('INVALID_TOOL_RESULT')
        res.json(result)
      } else {
        const result = ToolOutputs['file.read'].parse(data)
        if (
          result.encoding !== 'stream' ||
          result.content !== undefined ||
          result.size !== receipt.size ||
          result.sha256 !== receipt.sha256
        )
          throw new DeviceRpcError('INVALID_TOOL_RESULT')
        if (receipt.size === 0) {
          res.removeHeader('Trailer')
          res.set('X-Content-SHA256', receipt.sha256)
        } else if (req.httpVersion === '1.1') {
          res.addTrailers({ 'X-Content-SHA256': receipt.sha256 })
        }
        res.end()
      }
    } catch (error) {
      this.logger.warn({
        event: 'file.transfer.client_failed',
        method: ticket.method,
        errorCode: error instanceof DeviceRpcError ? error.message : 'FILE_TRANSFER_FAILED',
        errorType: error instanceof Error ? error.name : 'UnknownError',
        headersSent: res.headersSent,
        destroyed: res.destroyed,
      })
      if (res.destroyed) return
      if (res.headersSent) {
        res.destroy()
        return
      }
      res.removeHeader('Trailer')
      res.removeHeader('Content-Disposition')
      res.removeHeader('Content-Type')
      if (error instanceof UnauthorizedException) {
        const code = uploading
          ? 'FILE_UPLOAD_AUTHORIZATION_EXPIRED'
          : 'FILE_DOWNLOAD_AUTHORIZATION_EXPIRED'
        res.status(401).json({ error: code })
        return
      }
      const code = error instanceof DeviceRpcError ? error.message : 'FILE_TRANSFER_FAILED'
      const statuses: Record<string, number> = {
        FILE_TRANSFER_BUSY: 503,
        FILE_TOO_LARGE: 413,
        FILE_SIZE_MISMATCH: 400,
        FILE_CONFLICT: 409,
        PERMISSION_DENIED: 403,
        POLICY_DENIED: 403,
        APPROVAL_DENIED: 403,
        WORKSPACE_NOT_FOUND: 404,
        // 下载目标或必须存在的上传目标缺失。
        FILE_NOT_FOUND: 404,
      }
      res.status(statuses[code] ?? 502).json({ error: code })
    }
  }

  /**
   * 将已校验的附件源接入设备写入流。Runtime 通过审批并检查目标版本后才消费附件。
   * @param open 按取消信号按需读取上游附件，正文仅在流中转发。
   * @param run 下发绑定原工作区和目标路径的写入请求。
   * @param signal 当前 MCP 调用的取消信号。
   * @returns Runtime 已完成写入的结果。
   */
  async writeFromSource(
    open: (signal: AbortSignal) => AsyncIterable<Uint8Array>,
    run: Ticket['run'],
    signal: AbortSignal,
    settings: RuntimeSettings = DEFAULT_SETTINGS,
  ) {
    const controller = new AbortController()
    const cancel = () => controller.abort()
    if (signal.aborted) cancel()
    signal.addEventListener('abort', cancel, { once: true })
    const source = Readable.from(open(controller.signal), { objectMode: false })
    // 在管道关闭设备响应之前保留上游业务错误，避免笼统的断流错误覆盖附件失败原因。
    source.once('error', (error) => controller.abort(error))
    try {
      const { data, receipt } = await this.relay(
        randomUUID(),
        run,
        controller,
        {
          fromClient: source,
          limit: settings.fileBinaryLimitBytes,
        },
        settings,
      )
      const result = ToolOutputs['file.write'].parse(data)
      if (result.sha256 !== receipt.sha256) throw new DeviceRpcError('INVALID_TOOL_RESULT')
      return result
    } finally {
      source.destroy()
      signal.removeEventListener('abort', cancel)
    }
  }

  /**
   * 通过设备流接收媒体卡片的预览内容，并在内存中按预览上限收集字节。
   * @param run 下发绑定原工作区和相对路径的预览读取请求。
   * @param signal 当前 MCP 调用的取消信号。
   * @returns 已核对大小和摘要的媒体或缩略图字节及对应元数据。
   */
  async readPreview(
    run: Ticket['run'],
    signal?: AbortSignal,
    settings: RuntimeSettings = DEFAULT_SETTINGS,
  ) {
    const controller = new AbortController()
    const cancel = () => controller.abort()
    if (signal?.aborted) cancel()
    signal?.addEventListener('abort', cancel, { once: true })
    const chunks: Buffer[] = []
    const sink = new Writable({
      write(chunk: Buffer, _encoding, done) {
        chunks.push(chunk)
        done()
      },
    })
    try {
      const { data, receipt } = await this.relay(
        randomUUID(),
        run,
        controller,
        {
          toClient: sink,
          limit: settings.filePreviewLimitBytes,
        },
        settings,
      )
      const metadata = ToolOutputs['file.read'].parse(data)
      if (
        metadata.encoding !== 'stream' ||
        metadata.content !== undefined ||
        metadata.size !== receipt.size ||
        metadata.sha256 !== receipt.sha256
      )
        throw new DeviceRpcError('INVALID_TOOL_RESULT')
      return { metadata, bytes: Buffer.concat(chunks, receipt.size) }
    } finally {
      sink.destroy()
      signal?.removeEventListener('abort', cancel)
    }
  }

  /** 仅设备控制消息携带的单次凭证可连接这条 HTTP 流。 */
  async device(id: string, req: Request, res: Response) {
    const bridge = this.bridges.get(id)
    if (
      !bridge ||
      bridge.claimed ||
      req.headers.authorization !== 'Bearer ' + bridge.key ||
      req.method !== (bridge.fromClient ? 'GET' : 'PUT')
    ) {
      this.logger.warn({ event: 'file.transfer.device_rejected' })
      res.status(404).end()
      return
    }
    bridge.claimed = true
    this.logger.log({
      event: 'file.transfer.device_claimed',
      direction: bridge.fromClient ? 'upload' : 'download',
    })
    res.once('close', () => {
      if (!res.writableFinished) bridge.controller.abort()
    })
    const hash = createHash('sha256')
    let size = 0
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        size += chunk.length
        if (size > bridge.limit) {
          const code = bridge.exactSize ? 'FILE_SIZE_MISMATCH' : 'FILE_TOO_LARGE'
          done(new DeviceRpcError(code))
          return
        }
        hash.update(chunk)
        done(null, chunk)
      },
    })
    try {
      if (bridge.fromClient) {
        res.set({ 'Content-Type': OCTET_STREAM, 'Cache-Control': 'no-store' })
        await pipeline(bridge.fromClient, limit, res, { signal: bridge.signal })
      } else {
        await pipeline(req, limit, bridge.toClient!, { signal: bridge.signal, end: false })
      }
      bridge.receipt = { size, sha256: hash.digest('hex') }
      if (!bridge.fromClient) res.status(204).end()
    } catch (error) {
      this.logger.warn({
        event: 'file.transfer.stream_failed',
        size,
        errorType: error instanceof Error ? error.name : 'UnknownError',
        errorCode: error instanceof DeviceRpcError ? error.message : 'FILE_TRANSFER_FAILED',
      })
      bridge.controller.abort(error)
      if (!res.destroyed) res.destroy()
    }
  }

  /** 注册流后再下发设备请求，确保设备获准开始时能够连接；中断或结束立即清理。 */
  private async relay(
    id: string,
    run: Ticket['run'],
    controller: AbortController,
    endpoints: Pick<Bridge, 'limit' | 'fromClient' | 'toClient' | 'exactSize'>,
    settings: RuntimeSettings,
  ) {
    if (this.bridges.size >= 32) throw new DeviceRpcError('FILE_TRANSFER_BUSY')
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(Math.max(settings.rpcTimeoutMs, settings.approvalTimeoutMs)),
    ])
    const key = randomBytes(32).toString('hex')
    const bridge: Bridge = { ...endpoints, key, claimed: false, controller, signal }
    if (signal.aborted) throw new DeviceRpcError('FILE_TRANSFER_FAILED')
    const interrupted = new Promise<never>((_resolve, reject) => {
      signal.addEventListener(
        'abort',
        () => {
          reject(
            signal.reason instanceof DeviceRpcError
              ? signal.reason
              : new DeviceRpcError('FILE_TRANSFER_FAILED'),
          )
        },
        { once: true },
      )
    })
    this.bridges.set(id, bridge)
    const startedAt = performance.now()
    try {
      const data = await Promise.race([run({ id, key }), interrupted])
      if (!bridge.receipt) throw new DeviceRpcError('FILE_TRANSFER_FAILED')
      this.logger.log({
        event: 'file.transfer.relay_completed',
        direction: bridge.fromClient ? 'upload' : 'download',
        size: bridge.receipt.size,
        durationMs: Math.round(performance.now() - startedAt),
      })
      return { data, receipt: bridge.receipt }
    } catch (error) {
      this.logger.warn({
        event: 'file.transfer.relay_failed',
        direction: bridge.fromClient ? 'upload' : 'download',
        claimed: bridge.claimed,
        aborted: signal.aborted,
        durationMs: Math.round(performance.now() - startedAt),
        errorCode: error instanceof DeviceRpcError ? error.message : 'FILE_TRANSFER_FAILED',
        errorType: error instanceof Error ? error.name : 'UnknownError',
      })
      throw error
    } finally {
      this.bridges.delete(id)
      controller.abort()
    }
  }
}
