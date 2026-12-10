import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import path from 'node:path'

import { RuntimeConnection } from './connection/runtime-connection'
import { LocalEvents } from './local/local-events'
import { startLocalServer } from './local/local-server'
import { logger, summarizeError } from './logger'
import { NotificationLaunch } from './notifications/notification-launch'
import { NotificationService } from './notifications/notification-service'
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
  const launch = new NotificationLaunch()
  const localKey = randomBytes(32).toString('base64url')
  const port = Number(process.env.RUNTIME_PORT || 18787)
  const approvals = new WriteApprovalQueue(() => {
    events.publish('write-approvals')
    try {
      notifications.reconcile()
    } catch (error) {
      logger.warn('notification.reconcile_failed', { error: summarizeError(error) })
    }
  })
  const notifications = new NotificationService(
    config,
    approvals,
    () => {
      events.publish('status')
      void connection.sync()
    },
    () => {
      // 只打开受信任的本机页面。凭据不传给通知辅助程序，也不放在子进程参数中。
      const ticket = launch.issue()
      if (!ticket) return
      const address = httpServer.address()
      const localPort = address && typeof address === 'object' ? address.port : port
      const url = 'http://127.0.0.1:' + localPort + '/approvals#launch=' + ticket
      const program =
        process.platform === 'win32'
          ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'rundll32.exe')
          : '/usr/bin/open'
      const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url]
      const child = spawn(program, args, { detached: true, stdio: 'ignore', windowsHide: true })
      child.on('error', () => logger.warn('notification.open_failed'))
      child.unref()
    },
  )
  const connection = new RuntimeConnection(config, approvals, events, notifications)
  const httpServer = startLocalServer({
    port,
    localKey,
    notificationLaunch: launch,
    notifications,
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
    notifications.dispose()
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
  void notifications
    .refresh()
    .catch((error: unknown) =>
      logger.warn('notification.refresh_failed', { error: summarizeError(error) }),
    )
}
void boot().catch((error: unknown) => exitOnFailure('RUNTIME_START_FAILED', error))
