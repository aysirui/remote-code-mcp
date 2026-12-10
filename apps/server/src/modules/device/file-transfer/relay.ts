import { createHash, randomBytes } from 'node:crypto'
import { type Readable, Transform, type Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { Logger } from '@nestjs/common'

import type { Request, Response } from 'express'

import type { RuntimeSettings } from '@rcm/protocol'

import { DeviceRpcError } from '../rpc/errors'

import type { TransferRequest } from './tickets'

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

/** 独立管理设备侧的一次性流凭据、背压、中断及摘要。 */
export class TransferRelay {
  private readonly logger = new Logger(TransferRelay.name)
  private readonly bridges = new Map<string, Bridge>()
  close() {
    for (const bridge of this.bridges.values()) bridge.controller.abort()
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
  async run(
    id: string,
    run: TransferRequest['run'],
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
