import { randomBytes } from 'node:crypto'

/** 本机桌面点击生成的一次性短期启动凭据；不得写入日志、通知内容或磁盘。 */
export class NotificationLaunch {
  private tickets = new Map<string, number>()

  issue() {
    const now = Date.now()
    for (const [ticket, expires] of this.tickets) if (expires <= now) this.tickets.delete(ticket)
    if (this.tickets.size >= 20) return undefined
    const ticket = randomBytes(32).toString('base64url')
    this.tickets.set(ticket, now + 30000)
    return ticket
  }

  consume(ticket: string) {
    const expires = this.tickets.get(ticket)
    this.tickets.delete(ticket)
    return expires !== undefined && expires > Date.now()
  }
}
