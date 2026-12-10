import { Injectable } from '@nestjs/common'

import type { BotManager } from '@rcm/bot-sdk/core'

import type { ApprovalChannel, ChannelConfig } from './types'

/** 单实例 Bot 注册表，仅存放部署配置和当前 SDK 管理器。 */
@Injectable()
export class BotRegistry {
  readonly channels = new Map<ApprovalChannel, ChannelConfig>()
  manager?: BotManager
}
