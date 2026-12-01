import { randomBytes } from 'node:crypto'

import { RuntimeConnection } from './connection/runtime-connection'
import { LocalEvents } from './local/local-events'
import { startLocalServer } from './local/local-server'
import { logger, summarizeError } from './logger'
import { WriteApprovalQueue } from './requests/write-approvals'
import { runtimeVersion } from './version'
import { load } from './workspace/state'

/** 记录无法继续运行的异常后以非零状态退出，不让进程带着未知状态继续执行。 */
function exitOnFailure(code: string, error: unknown): never {
  try {
    logger.fatal('runtime.fatal', { code, err: error })
  } finally {
    process.exit(1)
  }
}

process.once('uncaughtException', (error, origin) =>
  exitOnFailure(
    origin === 'unhandledRejection' ? 'UNHANDLED_REJECTION' : 'UNCAUGHT_EXCEPTION',
    error,
  ),
)
// 已运行的服务不因孤立的异步任务失败而退出；同步未捕获异常仍不能安全恢复。
process.on('unhandledRejection', (reason) => {
  logger.error('runtime.unhandled_rejection', { code: 'UNHANDLED_REJECTION', err: reason })
})

/** Runtime 组合入口：装配本地 API、审批队列和 Server 连接。 */
async function boot() {
  logger.info('runtime.starting', { version: runtimeVersion })
  const config = await load()
  const events = new LocalEvents()
  const approvals = new WriteApprovalQueue(() => events.publish('write-approvals'))
  const connection = new RuntimeConnection(config, approvals, events)
  const httpServer = startLocalServer({
    port: Number(process.env.RUNTIME_PORT || 18787),
    localKey: randomBytes(32).toString('base64url'),
    config,
    approvals,
    events,
    status: () => connection.status(),
    disconnect: () => connection.disconnect(),
    connect: () => connection.connect(),
    sync: () => connection.sync(),
  })
  let stopped = false
  const shutdown = () => {
    if (stopped) return
    stopped = true
    logger.info('runtime.stopping')
    connection.stop()
    httpServer.close()
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  httpServer.once('error', (error) => {
    logger.error('runtime.local_server.failed', {
      code: 'LOCAL_SERVER_START_FAILED',
      error: summarizeError(error),
    })
    process.exitCode = 1
    shutdown()
  })
  connection.connect()
}
void boot().catch((error: unknown) => exitOnFailure('RUNTIME_START_FAILED', error))
