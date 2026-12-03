import { randomUUID } from 'node:crypto'

import { type INestApplication, Logger } from '@nestjs/common'

import cookieParser from 'cookie-parser'
import { json, type NextFunction, type Request, type Response, Router, urlencoded } from 'express'

import { RPC_MESSAGE_LIMIT_BYTES } from '@rcm/protocol'

import { env } from './config/env'

/** 集中装配全局 HTTP 安全头、请求体限制、Cookie、CORS 与认证入口限流。 */
export function configureHttp(app: INestApplication) {
  const logger = new Logger('HTTP')
  // 仅记录路由模板，不记录原始 URL、查询参数或一次性文件地址。
  app.use((req: Request, res: Response, next: NextFunction) => {
    const requestId = randomUUID()
    const startedAt = performance.now()
    res.setHeader('X-Request-Id', requestId)
    const complete = (aborted: boolean) => {
      if (req.path === '/health' && res.statusCode < 400 && !aborted) return
      const fields = {
        event: 'http.completed',
        requestId: res.getHeader('X-Request-Id'),
        method: req.method,
        route: typeof req.route?.path === 'string' ? req.route.path : 'unmatched',
        statusCode: res.statusCode,
        durationMs: Math.round(performance.now() - startedAt),
        aborted,
      }
      if (res.statusCode >= 500) logger.error(fields)
      else if (aborted || res.statusCode >= 400) logger.warn(fields)
      else logger.debug(fields)
    }
    res.once('finish', () => complete(false))
    res.once('close', () => {
      if (!res.writableFinished) complete(true)
    })
    next()
  })
  // 文件端点始终传输原始字节，JSON 和表单文件也不能被请求体解析器提前消费。
  const parsers = Router()
  parsers.use('/mcp', json({ limit: RPC_MESSAGE_LIMIT_BYTES }))
  parsers.use(json({ limit: '1mb' }), urlencoded({ extended: false, limit: '16kb' }))
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (/^\/mcp\/files\//i.test(req.path)) return next()
    parsers(req, res, next)
  })
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Frame-Options', 'DENY')
    // OAuth 授权页 CSP 由 OAuthController 校验 redirect_uri 后设置。
    // 静态 form-action 'self' 会阻止 Chromium 在 POST 后跨域重定向。
    next()
  })
  app.use(cookieParser())
  app.enableCors({
    origin: [env.consoleUrl, env.publicUrl],
    credentials: true,
    allowedHeaders: ['content-type', 'x-csrf-token', 'authorization'],
  })
  // 进程内限流仅作为轻量保护；生产部署应配合共享限流或 WAF。
  const hits = new Map<string, { n: number; until: number }>()
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (
      !/\/api\/(auth\/(login|register|resend-activation|activate-email)|device\/pairing)|\/oauth\/(register|token)/.test(
        req.path,
      )
    )
      return next()
    if (hits.size >= 10000) {
      const now = Date.now()
      for (const [key, value] of hits) if (value.until <= now) hits.delete(key)
      // 达到内存上限时拒绝请求，不让计数器无限增长。
      if (hits.size >= 10000) return res.status(429).json({ error: 'rate_limited' })
    }
    const key = (req.ip || '') + req.path
    let h = hits.get(key)
    if (!h || h.until < Date.now()) {
      h = { n: 0, until: Date.now() + 60000 }
      hits.set(key, h)
    }
    if (++h.n > 20) return res.status(429).json({ error: 'rate_limited' })
    next()
  })
}
