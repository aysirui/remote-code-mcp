import { z } from 'zod'

/** 通知偏好不是操作授权，也不进入 RPC 资源限制。 */
export const NotificationSettingsSchema = z
  .object({
    enabled: z.boolean(),
    quickApproval: z.boolean(),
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
export const DeviceNotificationStateSchema = z.object({
  supported: z.boolean(),
  enabled: z.boolean(),
  localEnabled: z.boolean(),
  profileEnabled: z.boolean(),
  quickApproval: z.boolean(),
  available: z.boolean(),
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
