import { z } from 'zod'

/** 通知偏好不是操作授权，也不进入 RPC 资源限制。 */
export const NotificationSettingsSchema = z
  .object({
    enabled: z.boolean(),
    quickApproval: z.boolean(),
    showApprovalDetails: z.boolean().default(false),
    sound: z.boolean(),
    browserFallback: z.boolean(),
    approvalRequired: z.boolean(),
    approvalResult: z.boolean(),
    securityBlocked: z.boolean(),
    taskResult: z.boolean(),
    commandFailed: z.boolean(),
    connectionChanged: z.boolean(),
    deviceRevoked: z.boolean(),
  })
  .strict()
export type NotificationSettings = z.infer<typeof NotificationSettingsSchema>
export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  enabled: false,
  quickApproval: false,
  showApprovalDetails: false,
  sound: true,
  browserFallback: true,
  approvalRequired: true,
  approvalResult: true,
  securityBlocked: true,
  taskResult: true,
  commandFailed: false,
  connectionChanged: false,
  deviceRevoked: true,
}
export const NotificationEnvironmentSchema = z.object({
  permission: z.enum(['allowed', 'denied', 'unknown', 'unsupported']),
  permissionReason: z
    .enum([
      'Enabled',
      'DisabledForApplication',
      'DisabledForUser',
      'DisabledByGroupPolicy',
      'DisabledByManifest',
    ])
    .optional(),
  desktopSession: z.enum(['interactive', 'unavailable', 'console-user', 'unknown', 'unsupported']),
  checkedAt: z.number().int().optional(),
})
export type NotificationEnvironment = z.infer<typeof NotificationEnvironmentSchema>

/** 测试结果是当前 Runtime 进程的历史证据，而非系统权限或送达保证。 */
export const NotificationTestSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(['pending', 'received', 'notReceived', 'failed', 'expired', 'invalidated']),
  startedAt: z.number().int(),
  expiresAt: z.number().int(),
  completedAt: z.number().int().optional(),
})
export type NotificationTest = z.infer<typeof NotificationTestSchema>
export const NotificationTestConfirmationSchema = z
  .object({
    id: z.string().uuid(),
    received: z.boolean(),
  })
  .strict()

export const NotificationDiagnosticSchema = z.object({
  code: z.enum([
    'AVAILABLE',
    'UNKNOWN',
    'UNSUPPORTED_PLATFORM',
    'UNSUPPORTED_NODE_VERSION',
    'PROVIDER_LOAD_FAILED',
    'PROVIDER_INIT_FAILED',
    'NOTIFICATION_SEND_FAILED',
    'DESKTOP_SESSION_UNAVAILABLE',
    'PERMISSION_DENIED',
    'STOPPED',
  ]),
  platform: z.string().max(32),
  arch: z.string().max(32),
  nodeVersion: z.string().max(64),
  nodeRange: z.string().max(128),
  retryAt: z.number().int().optional(),
  branding: z.enum(['registered', 'default', 'unverified']).optional(),
  environment: NotificationEnvironmentSchema.optional(),
  componentReady: z.boolean().optional(),
})
export type NotificationDiagnostic = z.infer<typeof NotificationDiagnosticSchema>
export const DeviceNotificationStateSchema = z.object({
  supported: z.boolean(),
  enabled: z.boolean(),
  localEnabled: z.boolean(),
  profileEnabled: z.boolean(),
  quickApproval: z.boolean(),
  available: z.boolean(),
  diagnostic: NotificationDiagnosticSchema.optional(),
  test: NotificationTestSchema.optional(),
})
export type DeviceNotificationState = z.infer<typeof DeviceNotificationStateSchema>
export const NotificationPreferenceSchema = z
  .object({
    kind: z.literal('notification-preference'),
    id: z.string().uuid(),
    enabled: z.boolean(),
  })
  .strict()
export const NotificationPreferenceAckSchema = z.object({
  kind: z.literal('notification-preference-ack'),
  id: z.string().uuid(),
  state: DeviceNotificationStateSchema,
  applied: z.boolean(),
})
export const TaskNotificationSchema = z
  .object({
    kind: z.literal('task-notification'),
    id: z.string().uuid(),
    title: z.string().min(1).max(120),
    body: z.string().min(1).max(500),
    expiresAt: z.number().int(),
  })
  .strict()
export const TaskNotificationAckSchema = z.object({
  kind: z.literal('task-notification-ack'),
  id: z.string().uuid(),
  accepted: z.boolean(),
})
