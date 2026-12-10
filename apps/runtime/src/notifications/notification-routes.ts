import type { Router } from 'express'

import { NotificationSettingsSchema, NotificationTestConfirmationSchema } from '@rcm/protocol'

import type { NotificationService } from './notification-service'

export function registerNotificationRoutes(api: Router, notifications: NotificationService) {
  api.get('/notifications', (_req, res) =>
    res.json({ settings: notifications.settings(), state: notifications.state() }),
  )
  api.patch('/notifications', async (req, res) => {
    const parsed = NotificationSettingsSchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: '通知配置无效' })
      return
    }
    await notifications.configure(parsed.data)
    res.json({ settings: notifications.settings(), state: notifications.state() })
  })
  api.post('/notifications/refresh', async (_req, res) => {
    await notifications.refresh(true)
    res.json({ state: notifications.state() })
  })
  api.post('/notifications/test', (_req, res) => {
    if (!notifications.test()) {
      res.status(409).json({ error: '系统通知未开启、当前环境不可用或已有待确认的测试' })
      return
    }
    res.json({ accepted: true, state: notifications.state() })
  })
  api.post('/notifications/test/confirm', (req, res) => {
    const parsed = NotificationTestConfirmationSchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ error: '测试确认参数无效' })
      return
    }
    if (!notifications.confirmTest(parsed.data.id, parsed.data.received)) {
      res.status(409).json({ error: '该测试已过期、已处理或当前环境已变化，请重新发送测试通知' })
      return
    }
    res.json({ state: notifications.state() })
  })
}
