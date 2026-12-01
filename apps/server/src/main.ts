import 'reflect-metadata'

import { NestFactory } from '@nestjs/core'

import type { Request, Response } from 'express'

import { AppModule } from './app.module'
import { env } from './config/env'
import { configureHttp } from './http-bootstrap'

async function main() {
  env.validateServer()
  const app = await NestFactory.create(AppModule, { bodyParser: false })
  app.enableShutdownHooks()
  configureHttp(app)
  app
    .getHttpAdapter()
    .getInstance()
    .get('/health', (_req: Request, res: Response) => res.json({ ok: true }))
  await app.listen(env.port, '0.0.0.0')
  console.log('Remote Code MCP listening', env.publicUrl)
}
main().catch((e) => {
  console.error(e)
  process.exit(1)
})
