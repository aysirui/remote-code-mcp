import { randomUUID } from 'node:crypto'
import { Readable, Writable } from 'node:stream'

import {
  HttpException,
  Injectable,
  Logger,
  type OnApplicationShutdown,
  UnauthorizedException,
} from '@nestjs/common'

import type { Request, Response } from 'express'

import { DEFAULT_SETTINGS, type RuntimeSettings, ToolOutputs } from '@rcm/protocol'

import { DeviceConnections } from '../connection/registry'
import { RpcAuthorizationService } from '../rpc/authorization.service'
import { DeviceRpcError } from '../rpc/errors'
import { DeviceRpcService } from '../rpc/rpc.service'

import { TransferRelay } from './relay'
import { type TransferRequest, TransferTickets } from './tickets'

const OCTET_STREAM = 'application/octet-stream'

/**
 * 业务用途：文件传输服务，为 Runtime 与外部调用方提供受控的文件字节流中继能力。
 *
 * 主要职责：管理一次性文件地址、设备凭证和传输生命周期，协调票据与流式中继。
 * 职责边界：票据及流转发分别由 TransferTickets 和 TransferRelay 处理，本地文件访问和写入由 Runtime 负责。
 * 安全约束：限制临时凭据的用途、有效期及传输对象，文件正文不落到 Server 磁盘。
 */
@Injectable()
export class FileTransferService implements OnApplicationShutdown {
  private readonly logger = new Logger(FileTransferService.name)
  private readonly tickets = new TransferTickets()
  private readonly relay = new TransferRelay()

  constructor(
    private readonly authorization: RpcAuthorizationService,
    private readonly connections: DeviceConnections,
    private readonly rpc: DeviceRpcService,
  ) {}
  onApplicationShutdown() {
    this.close()
  }

  /** Server 关闭时撤回待领取地址并中止本机仍在进行的文件流。 */
  close() {
    this.tickets.clear()
    this.relay.close()
  }

  /** 核对归属后签发一次性地址；领取时复查原 OAuth 授权，执行时再核对工作区权限。 */
  async prepareFileTransfer(
    userId: string,
    clientId: string,
    workspaceId: string,
    operation: 'file.read' | 'file.write',
    payload: Record<string, unknown>,
    publicUrl: string,
    authorizeTransfer: () => Promise<void>,
  ) {
    let settings: RuntimeSettings
    try {
      const device = await this.authorization.authorize(userId, workspaceId, operation)
      settings = device.settings
      if (!this.connections.isOnline(device.id)) throw new DeviceRpcError('DEVICE_OFFLINE')
    } catch (error) {
      if (error instanceof HttpException) throw new DeviceRpcError(error.message)
      throw error
    }
    if (operation === 'file.write' && Number(payload.size) > settings.fileBinaryLimitBytes)
      throw new DeviceRpcError('FILE_TOO_LARGE')
    const run = (transfer: { id: string; key: string }) =>
      this.rpc.execute(userId, clientId, workspaceId, operation, { ...payload, transfer }, settings)
    return this.tickets.prepare(
      operation === 'file.read'
        ? { method: 'GET', authorizeTransfer, run }
        : { method: 'PUT', authorizeTransfer, size: Number(payload.size), run },
      publicUrl,
      settings,
    )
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
    this.tickets.consume(id)
    const controller = new AbortController()
    res.once('close', () => controller.abort())
    try {
      await ticket.authorizeTransfer()
      const { data, receipt } = await this.relay.run(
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
    run: TransferRequest['run'],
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
      const { data, receipt } = await this.relay.run(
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
    run: TransferRequest['run'],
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
      const { data, receipt } = await this.relay.run(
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

  /** 设备侧的传输入口交由流中继处理。 */
  device(id: string, req: Request, res: Response) {
    return this.relay.device(id, req, res)
  }
}
