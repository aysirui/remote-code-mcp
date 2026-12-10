import type { Router } from 'express'

import type { LocalLaunchTickets } from './launch-ticket'

/** 唯一的未携带管理 Token 的交换接口；仍受回环、Host、Origin 和一次性凭据保护。 */
export function registerLaunchRoutes(api: Router, tickets: LocalLaunchTickets, localKey: string) {
  api.post('/launch', (req, res) => {
    const ticket = req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1]
    if (!ticket || !tickets.consume(ticket)) {
      res
        .status(401)
        .json({ code: 'LOCAL_AUTH_REQUIRED', error: '本地启动链接无效、已使用或已过期' })
      return
    }
    res.json({ token: localKey })
  })
}
