import { randomUUID } from 'node:crypto'

import type { z } from 'zod'

import {
  DEFAULT_NOTIFICATION_SETTINGS,
  type NotificationSettings,
  type TaskNotificationSchema,
} from '@rcm/protocol'

import { logger } from '../logger'
import type { WriteApprovalQueue } from '../requests/write-approvals'
import { activeServer, type Config, save } from '../workspace/state'

import { approvalMessage } from './notification-policy'
import { NodeNotifierProvider } from './providers/node-notifier'
import type { NativeProvider } from './providers/types'

type EventName = Exclude<
  keyof NotificationSettings,
  'enabled' | 'sound' | 'quickApproval' | 'browserFallback'
>

/** 原生通知仅观察业务事件，不持有或扩大操作权限。 */
export class NotificationService {
  private readonly pending = new Set<string>()
  private readonly seen = new Map<string, number>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private lastConnectionNotice = 0
  private lastReport = 0

  constructor(
    private readonly config: Config,
    private readonly approvals: WriteApprovalQueue,
    private readonly changed: () => void,
    private readonly openApprovals: () => void,
    private readonly provider: NativeProvider = new NodeNotifierProvider(),
  ) {}

  settings() {
    return this.config.notifications ?? DEFAULT_NOTIFICATION_SETTINGS
  }

  state() {
    const settings = this.settings()
    const profileEnabled = activeServer(this.config).notificationsEnabled !== false
    return {
      supported: this.provider.supported,
      available: this.provider.available(),
      localEnabled: settings.enabled,
      profileEnabled,
      enabled: settings.enabled && profileEnabled,
      quickApproval: settings.quickApproval,
    }
  }

  browserFallback() {
    return (
      this.settings().browserFallback &&
      (!this.state().enabled || !this.state().available || !this.settings().approvalRequired)
    )
  }

  async configure(settings: NotificationSettings) {
    const previous = this.config.notifications
    this.config.notifications = settings
    try {
      await save(this.config)
    } catch (error) {
      if (this.config.notifications === settings) this.config.notifications = previous
      throw error
    }
    this.reconcile()
    this.changed()
  }

  async configureProfile(enabled: boolean) {
    // 远程只管理当前绑定，绝不提升本机总开关或快捷审批权限。
    const profile = activeServer(this.config)
    const previous = profile.notificationsEnabled
    profile.notificationsEnabled = enabled
    try {
      await save(this.config)
    } catch (error) {
      if (profile.notificationsEnabled === enabled) profile.notificationsEnabled = previous
      throw error
    }
    this.reconcile()
    this.changed()
  }

  private enabled(event: EventName) {
    return this.state().enabled && this.state().available && this.settings()[event]
  }

  reconcile() {
    for (const [id, expires] of this.seen) if (expires <= Date.now()) this.seen.delete(id)
    const approvals = this.approvals.list()
    const current = new Set(approvals.map((item) => item.id))
    for (const id of this.pending) {
      if (!current.has(id) || !this.enabled('approvalRequired')) {
        this.pending.delete(id)
        this.provider.remove(id)
      }
    }
    if (!this.enabled('approvalRequired')) return
    for (const approval of approvals) {
      if (
        approval.expiresAt <= Date.now() ||
        this.pending.has(approval.id) ||
        this.seen.has(approval.id)
      )
        continue
      const message = approvalMessage(approval, this.settings().quickApproval)
      this.pending.add(approval.id)
      this.seen.set(approval.id, approval.expiresAt)
      this.provider.notify(
        {
          id: approval.id,
          title: 'RCM · 操作待审批',
          ...message,
          sound: this.settings().sound,
          expiresAt: approval.expiresAt,
        },
        (action, failed) => {
          if (failed) {
            logger.warn('notification.delivery_failed', {
              kind: 'approval',
              approvalId: approval.id,
            })
            this.changed()
            return
          }
          if (!this.pending.has(approval.id) || !this.enabled('approvalRequired')) return
          if (action === '查看详情') this.openApprovals()
          else if (action === '拒绝' && this.settings().quickApproval)
            this.approvals.answer(approval.id, false, 'system-notification')
          else if (
            action === '批准' &&
            this.settings().quickApproval &&
            message.actions.includes(action)
          )
            this.approvals.answer(approval.id, true, 'system-notification')
        },
      )
    }
  }

  emit(
    event: EventName,
    title: string,
    body: string,
    id: string = randomUUID(),
    expiresAt = Date.now() + 60000,
  ) {
    if (!this.enabled(event) || expiresAt <= Date.now() || this.seen.has(id)) return false
    // 高频异常限流，最终任务与审批独立。
    if (event === 'connectionChanged' || event === 'securityBlocked' || event === 'commandFailed') {
      if (Date.now() - this.lastConnectionNotice < 3000) return false
      this.lastConnectionNotice = Date.now()
    }
    if (this.timers.size >= 40) return false
    this.seen.set(id, expiresAt)
    this.provider.notify(
      {
        id,
        title: title.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 120),
        body: body.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 180),
        sound: this.settings().sound,
      },
      (_action, failed) => {
        if (failed) {
          logger.warn('notification.delivery_failed', { kind: event })
          this.changed()
        }
      },
    )
    const timer = setTimeout(
      () => {
        this.provider.remove(id)
        this.timers.delete(id)
        this.seen.delete(id)
      },
      Math.min(60000, expiresAt - Date.now()),
    )
    timer.unref()
    this.timers.set(id, timer)
    return true
  }

  task(message: z.infer<typeof TaskNotificationSchema>) {
    if (Date.now() - this.lastReport < 1000) return false
    const accepted = this.emit(
      'taskResult',
      message.title,
      message.body,
      message.id,
      message.expiresAt,
    )
    if (accepted) this.lastReport = Date.now()
    return accepted
  }

  test() {
    if (!this.state().enabled || !this.state().available) return false
    if (this.timers.size >= 40) return false
    const id = randomUUID()
    this.provider.notify(
      { id, title: 'RCM · 测试通知', body: '系统通知发送测试', sound: this.settings().sound },
      (_action, failed) => {
        if (failed) this.changed()
      },
    )
    const timer = setTimeout(() => {
      this.provider.remove(id)
      this.timers.delete(id)
    }, 15000)
    timer.unref()
    this.timers.set(id, timer)
    return true
  }

  dispose() {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    this.pending.clear()
    this.seen.clear()
    this.provider.dispose()
  }
}
