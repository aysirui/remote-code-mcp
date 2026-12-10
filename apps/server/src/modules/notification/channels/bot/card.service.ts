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
    const delivery = this.deliveries.get(channel + ':' + cardId)
    if (!delivery || delivery.expiresAt <= Date.now()) {
      this.logger.warn({ event: 'approval.callback_ignored', ...trace, reason: 'CARD_INACTIVE' })
      return
    }
    if (
      actorId !== delivery.recipient.platformUserId ||
      (actionId !== 'approve' && actionId !== 'deny')
    ) {
      this.logger.warn({
        event: 'approval.callback_ignored',
        ...trace,
        reason: 'ACTOR_OR_ACTION_INVALID',
      })
      return
    }
    const confirmed = await delivery.answer(actionId === 'approve')
    const fields = { ...trace, requestId: delivery.requestId, approvalId: delivery.approvalId }
    if (confirmed) this.logger.log({ event: 'approval.callback_confirmed', ...fields })
    else this.logger.warn({ event: 'approval.callback_unconfirmed', ...fields })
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
    const cards = this.registry.manager?.cards
    if (!cards || !delivery) return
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
      .catch(() => 'unavailable' as const)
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
