import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common'

import type { Bot, BotAdapter } from '@rcm/bot-sdk/core'

import { hash } from '../../../../common/security'
import { env } from '../../../../config/env'

import { BotBindingService } from './binding.service'
import { BotCardService } from './card.service'
import { BotRegistry } from './registry'
import type { ApprovalChannel, ChannelConfig } from './types'

/**
 * 业务用途：Bot 生命周期服务，为配置启用的外部消息平台提供连接管理。
 *
 * 主要职责：注册各平台机器人，管理 SDK 连接的启动、重试及关闭，接入绑定消息和审批回调。
 * 职责边界：账号绑定、审批卡片及结果通知由专属服务处理，平台协议适配由 Bot SDK 负责。
 * 安全约束：依据部署配置启用渠道，连接及回调处理遵循对应 Bot 实例的隔离边界。
 */
@Injectable()
export class BotLifecycleService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(BotLifecycleService.name)
  private stopping = false
  private startup?: Promise<void>
  constructor(
    private readonly registry: BotRegistry,
    private readonly bindings: BotBindingService,
    private readonly cards: BotCardService,
  ) {}
  /** 按渠道读取配置并创建机器人，连接失败由管理器独立重试。 */
  onApplicationBootstrap() {
    const { feishuApproval: feishu, wecomApproval: wecom, dingtalkApproval: dingtalk } = env
    if (!feishu && !wecom && !dingtalk) return

    const core = import('@rcm/bot-sdk/core')
    const pendingBots: Promise<Bot | undefined>[] = []

    if (feishu) {
      const { appId, appSecret, botLink } = feishu
      pendingBots.push(
        this.registerChannel(core, 'feishu', { appId, botLink }, async () => {
          const { createAdapter } = await import('@rcm/bot-sdk/adapters/feishu')
          return createAdapter({ id: 'feishu', appId, appSecret })
        }),
      )
    }

    if (wecom) {
      const { botId, secret, botLink } = wecom
      pendingBots.push(
        this.registerChannel(
          core,
          'wecom',
          {
            appId: botId,
            botLink,
          },
          async () => {
            const { createAdapter } = await import('@rcm/bot-sdk/adapters/wecom')
            return createAdapter({
              id: 'wecom',
              botId,
              secret,
              cards: { textNoticeUrl: env.websiteUrl },
            })
          },
        ),
      )
    }

    if (dingtalk) {
      const { clientId, clientSecret, corpId, robotCode, cardTemplateId, botLink } = dingtalk
      pendingBots.push(
        this.registerChannel(
          core,
          'dingtalk',
          {
            appId: hash(JSON.stringify([corpId, clientId, robotCode])),
            botLink,
          },
          async () => {
            const { createAdapter } = await import('@rcm/bot-sdk/adapters/dingtalk')
            return createAdapter({
              id: 'dingtalk',
              clientId,
              clientSecret,
              corpId,
              robotCode,
              cards: {
                templateId: cardTemplateId,
                // 与已发布模板的 Label 变量及 reject、agree 组件保持一致，业务动作由调用方提供。
                buttonSlots: [
                  {
                    componentId: 'reject',
                    labelVariable: 'firstLabel',
                    visibleVariable: 'showFirst',
                    actionIdVariable: 'firstId',
                  },
                  {
                    componentId: 'agree',
                    labelVariable: 'secondLabel',
                    visibleVariable: 'showSecond',
                    actionIdVariable: 'secondId',
                  },
                ],
              },
              // 卡片适配器只提供字段名和校验结果，供排查真实模板及回调问题。
              onDiagnostic: (message) => this.logger.debug(`dingtalk：${message}`),
            })
          },
        ),
      )
    }

    this.startup = this.startBots(core, pendingBots)
  }

  /** 等待装配完成，统一停止机器人、重试和能力监听。 */
  async onApplicationShutdown() {
    this.stopping = true
    await this.startup
    await this.registry.manager?.stop()
  }

  /** 先登记渠道供绑定接口查询。加载失败时记录渠道并返回 undefined。 */
  private async registerChannel(
    core: Promise<typeof import('@rcm/bot-sdk/core')>,
    channel: ApprovalChannel,
    config: ChannelConfig,
    loadAdapter: () => Promise<BotAdapter>,
  ): Promise<Bot | undefined> {
    this.registry.channels.set(channel, config)
    try {
      const [{ createBot }, adapter] = await Promise.all([core, loadAdapter()])
      return createBot({
        adapter,
        onError: (error) => this.logger.warn(`${channel}：${error.message}`),
      })
    } catch {
      this.logger.warn(`${channel} 审批机器人配置未能加载`)
      return undefined
    }
  }

  /** 为各 Bot 的统一消息与卡片 API 注册审批业务处理，随后统一启停。 */
  private async startBots(
    core: Promise<typeof import('@rcm/bot-sdk/core')>,
    pendingBots: readonly Promise<Bot | undefined>[],
  ) {
    try {
      const [{ BotManager }, candidates] = await Promise.all([core, Promise.all(pendingBots)])
      const bots = candidates.filter((bot) => bot !== undefined)
      if (this.stopping || !bots.length) return

      const manager = new BotManager({
        bots,
        retryAfterMs: 30_000,
        onConnectionState: (botId, connected) => {
          if (connected) this.logger.log(`${botId} 审批机器人已连接`)
          else this.logger.warn(`${botId} 审批机器人未能启动，将重试`)
        },
      })
      manager.messages.onMessage(async ({ conversation, text }) => {
        // SDK 支持群消息；RCM 账号绑定只允许私聊，防止群内暴露绑定确认码。
        if (conversation.type === 'group') return
        const channel = conversation.botId as ApprovalChannel
        const config = this.registry.channels.get(channel)
        const code = /^绑定\s+([a-f0-9]{32})$/.exec(text.trim())?.[1]
        if (!config || !code) return
        const confirmation = await this.bindings.receiveCode(
          channel,
          config.appId,
          code,
          conversation.userId,
        )
        if (confirmation)
          await manager.messages.send(
            conversation,
            `请在发起绑定的 RCM 控制台输入确认码：${confirmation}。请勿把确认码发给他人。`,
          )
      })
      manager.cards.onAction((event) => this.cards.handleAction(event))
      this.registry.manager = manager
      await manager.start()
    } catch {
      this.logger.warn('审批机器人网关未能启动')
    }
  }
}
