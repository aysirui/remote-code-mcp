import type { approvalChannelBindings as bindings } from '../../../../infrastructure/database/schema'

/** 绑定代次与收件人，关联单次 RPC，避免重新绑定后使用旧卡片。 */
export type ApprovalRecipient = typeof bindings.$inferSelect

/** 支持的部署级渠道标识。 */
export type ApprovalChannel = ApprovalRecipient['channel']

/** 已配置渠道的应用标识、分享链接和卡片选项。 */
export interface ChannelConfig {
  /** 当前应用的身份，用于区分不同应用的绑定。 */
  appId: string
  /** 供用户打开机器人私聊的分享链接。 */
  botLink?: string
}
