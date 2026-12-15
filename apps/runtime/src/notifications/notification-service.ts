import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

import type { z } from 'zod'

import { createNotifier, type NotificationButton, type NotificationClient } from '@rcm/notifier-sdk'
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  type NotificationSettings,
  type TaskNotificationSchema,
} from '@rcm/protocol'

import { logger } from '../logger'
import type { WriteApprovalQueue } from '../requests/write-approvals'
import { activeServer, type Config, save } from '../workspace/state'

import { eventContent } from './notification-content'
import { approvalMessage } from './notification-policy'

/** 品牌资源属于 Runtime；SDK 只接收调用方配置，不寻找 Runtime 文件。 */
function createRuntimeNotifier() {
  const directory =
    process.platform === 'darwin'
      ? path.join(homedir(), 'Library', 'Application Support', 'RCM Runtime', 'Notifications')
      : path.join(
          process.env.LOCALAPPDATA ?? path.join(homedir(), 'AppData', 'Local'),
          'RCM Runtime',
          'Notifications',
        )
  return createNotifier({
    brand: {
      appName: 'RCM Runtime',
      appId: 'com.aysirui.rcm.runtime',
      directory,
      logo: async () => {
        for (const filename of [
          path.resolve(__dirname, '../../web/public/logo-square.png'),
          path.resolve(__dirname, '../../web/logo-square.png'),
        ]) {
          try {
            return await readFile(filename)
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
          }
        }
        throw Error('NOTIFICATION_LOGO_MISSING')
      },
    },
    logger: (level, event, details) => logger[level](event, details),
  })
}

type EventName = Exclude<
  keyof NotificationSettings,
  'enabled' | 'sound' | 'quickApproval' | 'browserFallback' | 'showApprovalDetails'
>

/** 原生通知仅观察业务事件，不持有或扩大操作权限。 */
export class NotificationService {
  private readonly pending = new Set<string>()
  private readonly seen = new Map<string, number>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private lastConnectionNotice = 0
  private lastReport = 0
  private recoveryTimer?: ReturnType<typeof setTimeout>
  private refreshing?: Promise<void>
  private stopped = false

  constructor(
    private readonly config: Config,
    private readonly approvals: WriteApprovalQueue,
    private readonly changed: () => void,
    private readonly openApprovals: () => void,
    private readonly provider: NotificationClient = createRuntimeNotifier(),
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
      diagnostic: this.provider.getStatus(),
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

  private scheduleRecovery() {
    if (this.recoveryTimer) clearTimeout(this.recoveryTimer)
    this.recoveryTimer = undefined
    const diagnostic = this.provider.getStatus()
    if (this.stopped || !this.settings().enabled || diagnostic.retryAt === undefined) return
    this.recoveryTimer = setTimeout(
      () => void this.refresh(),
      Math.max(0, diagnostic.retryAt - Date.now()),
    )
    this.recoveryTimer.unref()
  }

  refresh(manual = false): Promise<void> {
    if (this.stopped) return Promise.resolve()
    if (this.refreshing) return this.refreshing
    this.refreshing = this.refreshProvider(manual).finally(() => {
      this.refreshing = undefined
    })
    return this.refreshing
  }

  private async refreshProvider(manual: boolean) {
    const previous = this.provider.getStatus().code
    // 禁用时不创建开始菜单快捷方式或辅助应用；显式重新检测可主动准备组件。
    if (this.settings().enabled || manual) await this.provider.refresh()
    if (this.stopped) return
    const diagnostic = this.provider.getStatus()
    if (diagnostic.code === 'UNSUPPORTED_NODE_VERSION')
      logger.warn('notification.unsupported_node', {
        code: diagnostic.code,
        nodeVersion: diagnostic.nodeVersion,
        nodeRange: diagnostic.nodeRange,
        message: '当前 Node.js 不支持原生系统通知，Runtime 核心功能不受影响。',
      })
    if (diagnostic.code !== 'AVAILABLE' && diagnostic.retryAt !== undefined)
      logger.warn('notification.provider_not_ready', {
        code: diagnostic.code,
        retryInMs: Math.max(0, diagnostic.retryAt - Date.now()),
      })
    if (previous !== 'AVAILABLE' && diagnostic.code === 'AVAILABLE') {
      // 降级期间的审批已由其他渠道接管；恢复后只发送新审批。
      for (const approval of this.approvals.list()) this.seen.set(approval.id, approval.expiresAt)
      logger.info('notification.provider_ready')
    }
    this.reconcile()
    this.scheduleRecovery()
    this.changed()
  }

  private deliveryFailed() {
    if (this.stopped) return
    this.reconcile()
    this.scheduleRecovery()
    this.changed()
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
    if (
      previous?.showApprovalDetails !== settings.showApprovalDetails ||
      previous?.quickApproval !== settings.quickApproval
    ) {
      // 本机隐私或快捷审批设置变化时，撤回已显示的旧通知并使其回调失效。
      for (const id of this.pending) this.provider.remove(id)
      this.pending.clear()
    }
    if (settings.enabled && !this.provider.available()) {
      await this.refresh()
      return
    }
    this.reconcile()
    this.scheduleRecovery()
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
        logger.debug('notification.withdrawn', { approvalId: id })
      }
    }
    if (!this.enabled('approvalRequired')) return
    for (const approval of approvals) {
      if (!this.enabled('approvalRequired')) break
      if (
        approval.expiresAt <= Date.now() ||
        this.pending.has(approval.id) ||
        this.seen.has(approval.id)
      )
        continue
      const message = approvalMessage(
        approval,
        this.settings().quickApproval,
        this.settings().showApprovalDetails,
      )
      this.pending.add(approval.id)
      this.seen.set(approval.id, approval.expiresAt)
      // 按钮 ID 与显示文案分离，所有平台统一使用中文，SDK 负责原生标签映射。
      const labels = {
        deny: '拒绝',
        approve: '批准',
        review: message.actions.includes('approve') ? '查看详情' : '查看并审批',
      }
      const buttons: NotificationButton[] = message.actions.map((id) => ({ id, label: labels[id] }))
      this.provider.notify(
        {
          id: approval.id,
          title: message.title,
          body: message.body,
          buttons,
          sound: this.settings().sound,
          expiresAt: approval.expiresAt,
        },
        (event) => {
          if (event.type === 'error') {
            logger.warn('notification.delivery_failed', {
              kind: 'approval',
              approvalId: approval.id,
              code: this.provider.getStatus().code,
            })
            this.deliveryFailed()
            return
          }
          if (event.type === 'timeout' || event.type === 'dismissed') {
            // 通知生命周期结束不代表审批结束；保留 seen 防止重复弹窗，其他审批渠道仍可处理。
            if (this.pending.delete(approval.id)) this.provider.remove(approval.id)
            return
          }
          if (!this.pending.has(approval.id) || !this.enabled('approvalRequired')) {
            logger.warn('notification.action_ignored', {
              approvalId: approval.id,
              code: 'NOT_PENDING_OR_DISABLED',
            })
            return
          }
          const action =
            event.type === 'action'
              ? message.actions.find((id) => id === event.actionId)
              : event.type === 'click'
                ? 'review'
                : undefined
          if (!action || !message.actions.includes(action)) {
            logger.debug('notification.action_ignored', {
              approvalId: approval.id,
              code: 'UNRECOGNIZED_ACTION',
            })
            return
          }
          if (action === 'review') {
            logger.info('notification.review_requested', { approvalId: approval.id })
            this.openApprovals()
            return
          }
          // 两种决定均复核当前展示和本机设置，旧通知不能绕过后来关闭的隐私或快捷审批选项。
          if (
            !approvalMessage(
              approval,
              this.settings().quickApproval,
              this.settings().showApprovalDetails,
            ).actions.includes(action)
          ) {
            logger.warn('notification.action_ignored', {
              approvalId: approval.id,
              code: 'QUICK_APPROVAL_CHANGED',
            })
            return
          }
          const approved = action === 'approve'
          const accepted = this.approvals.answer(approval.id, approved, 'system-notification')
          logger.info('notification.approval_decision', {
            approvalId: approval.id,
            approved,
            status: accepted ? 'accepted' : 'not_pending',
          })
          if (!accepted) {
            this.emit('approvalResult', 'RCM · 审批未受理', '审批已过期或已由其他渠道处理')
            return
          }
          this.emit(
            'approvalResult',
            approved ? 'RCM · 审批已批准' : 'RCM · 审批已拒绝',
            approval.workspaceName + ' · ' + (approved ? '等待实际执行结果' : '操作不会执行'),
          )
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
    duration?: 'short' | 'long',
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
        ...eventContent(title, body),
        ...(duration ? { duration } : {}),
        sound: this.settings().sound,
        expiresAt,
      },
      (result) => {
        if (result.type === 'error') {
          logger.warn('notification.delivery_failed', {
            kind: event,
            code: this.provider.getStatus().code,
          })
          this.deliveryFailed()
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

  dispose() {
    this.stopped = true
    if (this.recoveryTimer) clearTimeout(this.recoveryTimer)
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    this.pending.clear()
    this.seen.clear()
    this.provider.dispose()
  }
}
