import { Injectable, Logger } from '@nestjs/common'

import type { CardRef } from '@rcm/bot-sdk/cards'
import type { CardActionEvent } from '@rcm/bot-sdk/core'
import type { ApprovalNotice } from '@rcm/protocol'

import { BotBindingService } from './binding.service'
import { BotRegistry } from './registry'
import type { ApprovalRecipient } from './types'

/** 已投递卡片的短期路由，仅在内存中保留已发摘要以更新状态。 */
interface Delivery {
  /** 审批关联标识，仅用于短期路由及诊断。 */
  requestId: string
  approvalId: string
  recipient: ApprovalRecipient
  /** 发布时的原卡正文，不含 Runtime 本机专用详情。 */
  body: string
  /** 同一渠道内关联审批卡和结算通知的展示编号。 */
  reference: string
  expiresAt: number
  answer: (approved: boolean) => Promise<boolean>
  processing?: boolean
}

/** 原卡结果标题；审批通过只表示批准了请求。 */
const messages = {
  approved: '审批已通过',
  denied: '审批已拒绝',
  expired: '审批已过期',
  cancelled: '审批已失效',
}

/** Runtime 返回的审批结论。 */
type ApprovalStatus = keyof typeof messages

type ClosedDelivery = Pick<Delivery, 'recipient' | 'reference'> & {
  status: ApprovalStatus
  forgetAt: number
}

/**
 * 业务用途：Bot 审批卡片服务，为外部消息渠道提供交互式审批能力。
 *
 * 主要职责：投递审批卡片、处理平台交互回调，更新审批结果状态并复核绑定及卡片关联关系。
 * 职责边界：审批路由和授权判断由审批领域负责，最终审批结论由 Runtime 确认；平台交互通过 Bot SDK 实现。
 * 安全约束：回调须匹配有效绑定和原卡片关联关系，不将平台按钮回调直接视为最终审批结论。
 */
@Injectable()
export class BotCardService {
  private readonly logger = new Logger(BotCardService.name)
  private readonly deliveries = new Map<string, Delivery>()
  private readonly closed = new Map<string, ClosedDelivery>()
  constructor(
    private readonly registry: BotRegistry,
    private readonly bindings: BotBindingService,
  ) {}
  /** 校验私聊、点击者与动作后转发决定；平台更新窗口由 SDK 自动管理。 */
  async handleAction({
    botId: channel,
    cardId,
    actorId,
    actionId,
    conversation,
  }: CardActionEvent): Promise<void> {
    // 审批渠道使用私发原卡；SDK 只提供会话上下文，审批是否允许群聊由本业务明确决定。
    if (conversation?.type === 'group') return
    const trace = { channel, cardId }
    this.logger.log({ event: 'approval.callback_received', ...trace })
    const key = channel + ':' + cardId
    const delivery = this.deliveries.get(key)
    const closed = this.closed.get(key)
    const record = delivery ?? closed
    if (!record || (closed && closed.forgetAt <= Date.now())) {
      this.closed.delete(key)
      this.logger.warn({ event: 'approval.callback_ignored', ...trace, reason: 'CARD_INACTIVE' })
      return
    }
    if (
      actorId !== record.recipient.platformUserId ||
      (actionId !== 'approve' && actionId !== 'deny')
    ) {
      this.logger.warn({
        event: 'approval.callback_ignored',
        ...trace,
        reason: 'ACTOR_OR_ACTION_INVALID',
      })
      return
    }
    if (!delivery || delivery.expiresAt <= Date.now()) {
      await this.feedback(record, closed ? messages[closed.status] : messages.expired)
      return
    }
    if (delivery.processing) {
      await this.feedback(delivery, '审批正在处理，请勿重复点击')
      return
    }
    delivery.processing = true
    const fields = { ...trace, requestId: delivery.requestId, approvalId: delivery.approvalId }
    try {
      const confirmed = await delivery.answer(actionId === 'approve')
      if (confirmed) this.logger.log({ event: 'approval.callback_confirmed', ...fields })
      else {
        this.logger.warn({ event: 'approval.callback_unconfirmed', ...fields })
        const settled = this.closed.get(key)
        await this.feedback(
          delivery,
          settled ? messages[settled.status] : '审批尚未确认，请查看 Runtime 审批状态',
        )
      }
    } catch {
      this.logger.warn({ event: 'approval.callback_failed', ...fields })
      await this.feedback(delivery, '审批处理失败，请查看 Runtime 审批状态')
    } finally {
      delivery.processing = false
    }
  }

  /** 仅向仍有效的原卡私聊绑定反馈，不修改已经结算的执行结果卡。 */
  private async feedback(record: Pick<Delivery, 'recipient' | 'reference'>, message: string) {
    const { recipient, reference } = record
    try {
      if (!(await this.bindings.isCurrent(recipient))) return
      await this.registry.manager?.messages.send(
        { botId: recipient.channel, userId: recipient.platformUserId },
        message + '\n' + reference,
      )
    } catch {
      this.logger.warn({ event: 'approval.feedback_failed', channel: recipient.channel })
    }
  }

  /** 私发审批卡；设备显示名由 Server 提供，失败不影响 Runtime 本地审批。 */
  async deliver(
    recipient: ApprovalRecipient,
    notice: ApprovalNotice,
    deviceName: string,
    answer: Delivery['answer'],
  ) {
    const cards = this.registry.manager?.cards
    if (!cards || notice.expiresAt <= Date.now() || !(await this.bindings.isCurrent(recipient)))
      return
    const reference = `审批编号 ${notice.approvalId.slice(0, 8)}`
    const body = `${reference}\n设备：${deviceName.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim() || '未命名设备'}\n${notice.summary}`
    const title = 'RCM 操作审批'
    const approve = { id: 'approve', label: '批准', style: 'primary' } as const
    const deny = { id: 'deny', label: '拒绝', style: 'secondary' } as const
    const ref = await cards.send(
      { botId: recipient.channel, userId: recipient.platformUserId },
      // 所有审批渠道统一左侧拒绝、右侧批准，按钮文案与动作保持同序。
      {
        title,
        body,
        buttons: [deny, approve],
      },
    )
    this.logger.log({
      event: 'approval.card_delivered',
      channel: recipient.channel,
      cardId: ref.cardId,
      requestId: notice.requestId,
      approvalId: notice.approvalId,
    })
    this.deliveries.set(recipient.channel + ':' + ref.cardId, {
      requestId: notice.requestId,
      approvalId: notice.approvalId,
      recipient,
      body,
      reference,
      expiresAt: notice.expiresAt,
      answer,
    })
    return ref
  }

  /** 清除决策路由并更新原卡；无法更新时，仅向仍有效的绑定补发结算文本。 */
  async close(ref: CardRef, status: ApprovalStatus) {
    const key = ref.botId + ':' + ref.cardId
    const delivery = this.deliveries.get(key)
    this.deliveries.delete(key)
    if (!delivery) return
    // 保留短期结论供旧按钮反馈，不保留可执行的审批回调或正文。
    const now = Date.now()
    for (const [id, item] of this.closed) if (item.forgetAt <= now) this.closed.delete(id)
    this.closed.set(key, {
      recipient: delivery.recipient,
      reference: delivery.reference,
      status,
      forgetAt: now + 10 * 60_000,
    })
    if (this.closed.size > 1000) this.closed.delete(this.closed.keys().next().value!)
    const cards = this.registry.manager?.cards
    if (!cards) return
    const title = messages[status]
    const trace = {
      channel: ref.botId,
      cardId: ref.cardId,
      requestId: delivery.requestId,
      approvalId: delivery.approvalId,
      status,
    }
    const result = await cards
      .update(ref, { title, body: delivery.body, buttons: [] })
      .catch((error: unknown) => {
        this.logger.warn({
          event: 'approval.card_update_error',
          ...trace,
          errorName: error instanceof Error ? error.name : typeof error,
        })
        return 'unavailable' as const
      })
    // 主动更新抛错与不支持更新均补发结果，避免用户误认为未批准；不恢复已消费的审批。
    if (result === 'unavailable') {
      this.logger.warn({ event: 'approval.card_update_failed', ...trace })
      if (!(await this.bindings.isCurrent(delivery.recipient))) return
      await this.registry.manager?.messages.send(
        { botId: ref.botId, userId: delivery.recipient.platformUserId },
        `${title}\n${delivery.reference}`,
      )
      this.logger.log({ event: 'approval.card_result_notified', ...trace })
    } else this.logger.log({ event: 'approval.card_updated', ...trace, result })
  }
}
