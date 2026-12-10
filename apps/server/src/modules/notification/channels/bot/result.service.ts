import { Injectable } from '@nestjs/common'

import type { CardRef } from '@rcm/bot-sdk/cards'
import type { BotManager } from '@rcm/bot-sdk/core'

import { type CommandResultNotice, renderCommandResult } from '../../messages/command-result'
import { type GitResultNotice, renderGitResult } from '../../messages/git-result'

import { BotBindingService } from './binding.service'
import { BotRegistry } from './registry'
import type { ApprovalRecipient } from './types'

/**
 * 业务用途：Bot 结果通知服务，为已绑定渠道提供工具执行及任务结果通知。
 *
 * 主要职责：投递 Command、Git 与任务结果，复用对应消息模板及 SDK 平台能力。
 * 职责边界：有效收件人由 BotBindingService 提供，消息格式由对应模板负责，不负责工具执行、审批决策或任务结果生成。
 * 安全约束：按有效绑定渠道投递结果，遵循消息模板及上游结果数据的隐私边界。
 */
@Injectable()
export class BotResultService {
  constructor(
    private readonly registry: BotRegistry,
    private readonly bindings: BotBindingService,
  ) {}
  /** 命令结果展示临时完整命令，不提供审批动作，不写入持久化存储或诊断日志。 */
  async notifyCommandResult(
    recipient: ApprovalRecipient,
    notice: CommandResultNotice,
    original?: CardRef,
  ) {
    const manager = this.registry.manager
    if (!manager || !(await this.bindings.isCurrent(recipient))) return
    const { title, body } = renderCommandResult(notice)
    await this.deliverOperationResult(manager, recipient, title, body, original)
  }

  /** 任务报告使用当前绑定的私聊文本渠道，不持久化正文，不对不确定的投递自动重试。 */
  async notifyTaskResult(
    recipient: ApprovalRecipient,
    title: string,
    body: string,
  ): Promise<boolean> {
    const manager = this.registry.manager
    if (
      !manager ||
      !manager.get(recipient.channel)?.isConnected() ||
      !(await this.bindings.isCurrent(recipient))
    )
      return false
    await manager.messages.send(
      { botId: recipient.channel, userId: recipient.platformUserId },
      `${title}\n${body}`,
    )
    return true
  }

  /** Git 结果只展示实际提交元数据与失败原因，不发送 Diff 或 Git 输出。 */
  async notifyGitResult(recipient: ApprovalRecipient, notice: GitResultNotice, original?: CardRef) {
    const manager = this.registry.manager
    if (!manager || !(await this.bindings.isCurrent(recipient))) return
    const { title, body } = renderGitResult(notice)
    await this.deliverOperationResult(manager, recipient, title, body, original)
  }

  /** 命令和 Git 共用渠道交付逻辑，更新失败时回退到独立消息。 */
  private async deliverOperationResult(
    manager: BotManager,
    recipient: ApprovalRecipient,
    title: string,
    body: string,
    original?: CardRef,
  ) {
    const target = { botId: recipient.channel, userId: recipient.platformUserId }
    const card = { title, body, buttons: [] }
    if (original) {
      const updated = await manager.cards.update(original, card).catch(() => 'unavailable' as const)
      if (updated !== 'unavailable') return
      if (await this.bindings.isCurrent(recipient))
        await manager.messages.send(target, `${title}\n${body}`)
      return
    }
    try {
      await manager.cards.send(target, card)
    } catch {
      if (await this.bindings.isCurrent(recipient))
        await manager.messages.send(target, `${title}\n${body}`)
    }
  }
}
