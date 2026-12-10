import { randomBytes } from 'node:crypto'

export const AUTOMATIC_LAUNCH_TTL_MS = 30_000
export const MANUAL_LAUNCH_TTL_MS = 120_000
const MAX_TICKETS = 20

/** 仅由本机可信交互入口签发，内存保存、一次有效，禁止持久化或写入日志。 */
export class LocalLaunchTickets {
  private readonly tickets = new Map<string, number>()
  private stopped = false

  issue(kind: 'automatic' | 'manual' = 'automatic') {
    if (this.stopped) return undefined
    const now = Date.now()
    for (const [ticket, expires] of this.tickets) {
      if (expires <= now) this.tickets.delete(ticket)
    }
    if (this.tickets.size >= MAX_TICKETS) return undefined
    const ticket = randomBytes(32).toString('base64url')
    const ttl = kind === 'manual' ? MANUAL_LAUNCH_TTL_MS : AUTOMATIC_LAUNCH_TTL_MS
    this.tickets.set(ticket, now + ttl)
    return ticket
  }

  consume(ticket: string) {
    const expires = this.tickets.get(ticket)
    this.tickets.delete(ticket)
    return !this.stopped && expires !== undefined && expires > Date.now()
  }

  revoke(ticket: string) {
    this.tickets.delete(ticket)
  }

  dispose() {
    this.stopped = true
    this.tickets.clear()
  }
}
