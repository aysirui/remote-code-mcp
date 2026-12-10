import { randomBytes } from 'node:crypto'

import { ConflictException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common'

import { hash } from '../../../../common/security'

import { BotBindingRepository } from './binding.repository'
import { BotRegistry } from './registry'
import type { ApprovalChannel, ApprovalRecipient } from './types'

/**
 * 业务用途：Bot 账号绑定服务，为平台账号和外部消息渠道建立通知关系。
 *
 * 主要职责：管理绑定挑战、候选身份确认、解绑及通知开关，查询有效收件人并复核绑定代次。
 * 职责边界：绑定持久化由 BotBindingRepository 负责，Bot 连接管理及审批卡片投递由相应服务负责。
 * 安全约束：按有效绑定关系与代次校验收件人，避免向已解绑或失效的目标发送消息。
 */
@Injectable()
export class BotBindingService {
  private readonly logger = new Logger(BotBindingService.name)
  constructor(
    private readonly repository: BotBindingRepository,
    private readonly registry: BotRegistry,
  ) {}
  /** 只列出配置齐全的渠道，不暴露平台身份。 */
  async status(userId: string) {
    if (!this.registry.channels.size) return []
    const rows = await this.bindings(userId)
    return [...this.registry.channels.keys()].map((channel) => {
      const binding = rows.find((row) => row.channel === channel)
      return { channel, bound: !!binding, enabled: binding?.enabled ?? false }
    })
  }

  /** 为登录用户生成短期一次性绑定码；新挑战替换旧挑战。 */
  async begin(userId: string, channel: ApprovalChannel) {
    const config = this.registry.channels.get(channel)
    if (!config || !this.registry.manager?.get(channel)?.isConnected())
      throw new ServiceUnavailableException('此渠道机器人暂不可用')
    if ((await this.bindings(userId)).some((row) => row.channel === channel))
      throw new ConflictException('请先解除此渠道绑定')
    const code = randomBytes(16).toString('hex')
    const expiresAt = new Date(Date.now() + 5 * 60_000)
    const row = {
      userId,
      channel,
      appId: config.appId,
      codeHash: hash(code),
      expiresAt,
      platformUserId: null,
      confirmationHash: null,
    }
    await this.repository.saveChallenge(row)
    return {
      botLink: config.botLink,
      message: `绑定 ${code}`,
      expiresAt: expiresAt.toISOString(),
    }
  }

  /** 从已验证的机器人私聊取得候选身份；原码只消费一次，确认码仅回复候选者。 */
  async receiveCode(channel: ApprovalChannel, appId: string, code: string, platformUserId: string) {
    if (
      !platformUserId ||
      platformUserId.length > 128 ||
      (channel === 'feishu' && !platformUserId.startsWith('ou_'))
    )
      return
    const confirmation = randomBytes(16).toString('hex')
    if (
      await this.repository.claimChallenge(
        channel,
        appId,
        hash(code),
        platformUserId,
        hash(confirmation),
      )
    )
      return confirmation
  }

  /** 仅允许发起账号用机器人回传的确认码完成绑定，事务内消费挑战。 */
  async confirm(userId: string, channel: ApprovalChannel, confirmation: string) {
    const appId = this.registry.channels.get(channel)?.appId
    if (!appId) throw new ServiceUnavailableException('此审批渠道未启用')
    try {
      if (!(await this.repository.confirm(userId, channel, appId, hash(confirmation))))
        throw new ConflictException('确认码无效或已过期，请重新绑定')
    } catch (error) {
      const cause = error instanceof Error ? (error.cause ?? error) : error
      if (typeof cause === 'object' && cause && 'code' in cause && cause.code === 'ER_DUP_ENTRY')
        throw new ConflictException('该渠道身份或 RCM 账号已绑定')
      throw error
    }
  }

  /** 撤销绑定并取消未完成挑战；旧卡片不再有权提交决定。 */
  async unbind(userId: string, channel: ApprovalChannel) {
    if (!this.registry.channels.has(channel))
      throw new ServiceUnavailableException('此审批渠道未启用')
    await this.repository.unbind(userId, channel)
  }

  /** 开关通知但保留绑定；停用后重新启用也不能恢复旧卡权限。 */
  async setEnabled(userId: string, channel: ApprovalChannel, enabled: boolean) {
    const appId = this.registry.channels.get(channel)?.appId
    if (!appId) throw new ServiceUnavailableException('此审批渠道未启用')
    if (!(await this.repository.setEnabled(userId, channel, appId, enabled)))
      throw new ConflictException('请先完成渠道绑定')
  }

  /** 只读取当前部署已配置、账号仍活跃的绑定；未配置时不查表。 */
  private async bindings(userId: string) {
    if (!this.registry.channels.size) return []
    return (await this.repository.activeBindings(userId)).filter(
      (binding) => this.registry.channels.get(binding.channel)?.appId === binding.appId,
    )
  }

  /** 返回已启用且机器人已启动的收件人。 */
  async recipients(userId: string) {
    if (
      ![...this.registry.channels.keys()].some((channel) =>
        this.registry.manager?.get(channel)?.isConnected(),
      )
    )
      return []
    const bindings = await this.bindings(userId)
    const dingtalk = this.registry.channels.get('dingtalk')
    if (dingtalk) {
      const binding = bindings.find(({ channel }) => channel === 'dingtalk')
      if (!this.registry.manager?.get('dingtalk')?.isConnected())
        this.logger.debug('dingtalk 未选为收件渠道：机器人未就绪')
      else if (!binding) this.logger.debug('dingtalk 未选为收件渠道：当前账号未绑定当前机器人应用')
      else if (!binding.enabled) this.logger.debug('dingtalk 未选为收件渠道：当前账号未启用通知')
    }
    return bindings.filter(
      (binding) => binding.enabled && this.registry.manager?.get(binding.channel)?.isConnected(),
    )
  }

  /** 判断本次发卡绑定是否仍启用且未更换。 */
  async isCurrent(recipient: ApprovalRecipient): Promise<boolean> {
    return (await this.bindings(recipient.userId)).some(
      (binding) =>
        binding.channel === recipient.channel &&
        binding.enabled &&
        binding.revision === recipient.revision,
    )
  }
}
