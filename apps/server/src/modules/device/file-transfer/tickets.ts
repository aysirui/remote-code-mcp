import { randomUUID } from 'node:crypto'

import { Logger } from '@nestjs/common'

import { DEFAULT_SETTINGS, type RuntimeSettings } from '@rcm/protocol'

import { DeviceRpcError } from '../rpc/errors'

/** 一次性地址绑定传输方向和签发授权，短期记录只存放在 Server 内存。 */
export type TransferRequest = {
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

/** 一次性地址的签发、有效期和消费均归本注册表。 */
export class TransferTickets {
  private readonly logger = new Logger(TransferTickets.name)
  private readonly tickets = new Map<string, Ticket>()
  clear() {
    this.tickets.clear()
  }
  get(id: string) {
    return this.tickets.get(id)
  }
  consume(id: string) {
    this.tickets.delete(id)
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
}
