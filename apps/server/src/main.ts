import 'reflect-metadata'

import { Logger } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'

import type { Request, Response } from 'express'

import { AppModule } from './app.module'
import { env } from './config/env'
import { configureHttp } from './http-bootstrap'
import { ServerLogger } from './infrastructure/logger/logger'

/** 启动服务并在所有 Nest 模块中使用统一日志输出。 */
async function main() {
  const logger = new ServerLogger(env.logging)
  Logger.overrideLogger(logger)
  env.validateServer()
  const app = await NestFactory.create(AppModule, { bodyParser: false, logger })
  app.enableShutdownHooks()
  configureHttp(app)
  app
    .getHttpAdapter()
    .getInstance()
    .get('/health', (_req: Request, res: Response) => res.json({ ok: true }))
  await app.listen(env.port, '0.0.0.0')
  Logger.log({ event: 'server.started', port: env.port }, 'Server')
}
main().catch((e) => {
  Logger.fatal(
    {
      event: 'server.start_failed',
      errorType: e instanceof Error ? e.name : 'UnknownError',
      configField:
        e instanceof Error
          ? e.message.match(/^(?:必须配置 )?([A-Z][A-Z_]+)(?: |、|$)/)?.[1]
          : undefined,
    },
    'Server',
  )
  process.exit(1)
})
