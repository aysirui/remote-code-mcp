import { randomUUID } from 'node:crypto'

import type { NotificationTest } from '@rcm/protocol'

const TEST_TTL_MS = 120_000

/** 当前进程内只保留一次测试，确认必须关联同一个未过期的测试 ID。 */
export class NotificationTestSession {
  private current?: NotificationTest
  private timer?: ReturnType<typeof setTimeout>

  constructor(
    private readonly remove: (id: string) => void,
    private readonly changed: () => void,
  ) {}

  snapshot() {
    return this.current
  }

  start(send: (id: string, expiresAt: number, failed: () => void) => void) {
    if (this.current?.status === 'pending') return false
    const id = randomUUID()
    const startedAt = Date.now()
    this.current = { id, status: 'pending', startedAt, expiresAt: startedAt + TEST_TTL_MS }
    this.timer = setTimeout(() => this.finish(id, 'expired'), TEST_TTL_MS)
    this.timer.unref()
    try {
      send(id, this.current.expiresAt, () => this.finish(id, 'failed'))
    } catch {
      this.finish(id, 'failed')
    }
    this.changed()
    return true
  }

  private finish(
    id: string,
    status: Exclude<NotificationTest['status'], 'pending' | 'invalidated'>,
  ) {
    const current = this.current
    if (!current || current.id !== id || current.status !== 'pending') return false
    if (status !== 'expired' && current.expiresAt <= Date.now()) {
      this.finish(id, 'expired')
      return false
    }
    this.current = { ...current, status, completedAt: Date.now() }
    this.release(id)
    this.changed()
    return true
  }

  confirm(id: string, received: boolean) {
    return this.finish(id, received ? 'received' : 'notReceived')
  }

  invalidate() {
    const current = this.current
    if (!current || (current.status !== 'received' && current.status !== 'pending')) return
    this.current = { ...current, status: 'invalidated', completedAt: Date.now() }
    if (current.status === 'pending') this.release(current.id)
    this.changed()
  }

  private release(id: string) {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    this.remove(id)
  }

  dispose() {
    if (this.current?.status === 'pending') this.release(this.current.id)
    this.current = undefined
  }
}
