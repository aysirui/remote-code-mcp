import type { Router } from 'express'

import { NotificationSettingsSchema } from '@rcm/protocol'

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
      res.status(409).json({ error: '系统通知未开启或当前环境不可用' })
      return
    }
    res.json({ accepted: true })
  })
}
