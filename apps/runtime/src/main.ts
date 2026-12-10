import { randomBytes } from 'node:crypto'

import { RuntimeConnection } from './connection/runtime-connection'
import { LocalLaunchTickets } from './local/launch/launch-ticket'
import { LocalUiLauncher } from './local/launch/local-ui-launcher'
import { LocalEvents } from './local/local-events'
import { startLocalServer } from './local/local-server'
import { logger, summarizeError } from './logger'
import { NotificationService } from './notifications/notification-service'
import { WriteApprovalQueue } from './requests/write-approvals'
import { printNonInteractiveAccess, startTerminal } from './terminal/terminal-service'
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
  const tickets = new LocalLaunchTickets()
  const launcher = new LocalUiLauncher(tickets)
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
      const failed = () => logger.warn('notification.open_failed')
      if (!launcher.open('approvals', failed)) failed()
    },
  )
  const connection = new RuntimeConnection(config, approvals, events, notifications)
  const httpServer = startLocalServer({
    port,
    localKey,
    launchTickets: tickets,
    notifications,
    config,
    approvals,
    events,
    status: () => connection.status(),
    disconnect: () => connection.disconnect(),
    connect: () => connection.connect(),
    sync: () => connection.sync(),
  })
  let terminal: ReturnType<typeof startTerminal>
  let stopped = false
  httpServer.once('listening', () => {
    const address = httpServer.address()
    if (!address || typeof address === 'string' || stopped) return
    launcher.setListeningPort(address.port)
    terminal = startTerminal({
      launcher,
      status: () => {
        const snapshot = connection.status()
        const state = snapshot.paused
          ? '已暂停'
          : snapshot.online
            ? '已连接'
            : snapshot.paired
              ? '未连接'
              : '未配对'
        return [
          'RCM Runtime v' + runtimeVersion,
          '连接状态：' + state,
          '本地管理地址：' + launcher.address(),
          '待审批：' + approvals.list().length,
        ].join('\n')
      },
    })
    if (!terminal) printNonInteractiveAccess(launcher.address()!, localKey)
  })
  const shutdown = () => {
    if (stopped) return
    stopped = true
    terminal?.close()
    launcher.dispose()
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
