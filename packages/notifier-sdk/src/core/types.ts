/** 系统通知能力状态；不包含应用业务策略。 */
export interface NotificationEnvironment {
  permission: 'allowed' | 'denied' | 'unknown' | 'unsupported'
  permissionReason?:
    | 'Enabled'
    | 'DisabledForApplication'
    | 'DisabledForUser'
    | 'DisabledByGroupPolicy'
    | 'DisabledByManifest'
  desktopSession: 'interactive' | 'unavailable' | 'console-user' | 'unknown' | 'unsupported'
  checkedAt?: number
}

export interface NotificationStatus {
  code:
    | 'AVAILABLE'
    | 'UNKNOWN'
    | 'UNSUPPORTED_PLATFORM'
    | 'UNSUPPORTED_NODE_VERSION'
    | 'PROVIDER_LOAD_FAILED'
    | 'PROVIDER_INIT_FAILED'
    | 'NOTIFICATION_SEND_FAILED'
    | 'DESKTOP_SESSION_UNAVAILABLE'
    | 'PERMISSION_DENIED'
    | 'STOPPED'
  platform: string
  arch: string
  nodeVersion: string
  nodeRange: string
  /** 建议重新检测的 Unix 毫秒时间戳。 */
  retryAt?: number
  branding?: 'registered' | 'default' | 'unverified'
  environment?: NotificationEnvironment
  componentReady?: boolean
}

/** 按钮 ID 由调用方定义，显示标签必须在单条通知中唯一。 */
export interface NotificationButton {
  id: string
  label: string
}

export interface NotificationOptions {
  id: string
  title: string
  body: string
  icon?: string
  sound?: boolean
  buttons?: NotificationButton[]
  /** 横幅展示偏好，独立于通知有效期；实际时长由操作系统决定。 */
  duration?: 'short' | 'long'
  /** 到期时间（Unix 毫秒），默认发送后 60 秒。此值为 SDK 上限。已注册的 Windows x64 交互支持横幅消失后继续回调；其他平台或降级路径可能提前结束交互。到期后旧按钮失效。 */
  expiresAt?: number
}

export type NotificationEvent =
  | { type: 'action'; actionId: string }
  | { type: 'click' | 'dismissed' | 'timeout' | 'unknown' }
  | { type: 'error'; code: NotificationStatus['code'] }

/** 应用提供品牌资源与日志接收器；SDK 不访问应用源码或业务日志模块。 */
export interface NotifierOptions {
  brand?: { appName: string; appId: string; logo: () => Promise<Buffer>; directory: string }
  logger?: (
    level: 'debug' | 'info' | 'warn',
    event: string,
    details: Record<string, unknown>,
  ) => void
}

export interface NotificationClient {
  readonly supported: boolean
  available(): boolean
  getStatus(): NotificationStatus
  /** 初始化或刷新组件、权限及桌面会话。 */
  refresh(): Promise<void>
  notify(options: NotificationOptions, onEvent?: (event: NotificationEvent) => void): void
  remove(id: string): void
  dispose(): void
}
