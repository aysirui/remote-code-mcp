import { WebSocket } from 'ws'

import {
  NotificationPreferenceSchema,
  RPC_MESSAGE_LIMIT_BYTES,
  TaskNotificationSchema,
} from '@rcm/protocol'

import { LocalEvents } from '../local/local-events'
import { logger, summarizeError } from '../logger'
import type { NotificationService } from '../notifications/notification-service'
import { handleGatewayMessage } from '../requests/request-handler'
import { WriteApprovalQueue } from '../requests/write-approvals'
import { runtimeVersion } from '../version'
import { activeServer, type Config, publicWs, serverWorkspaces } from '../workspace/state'

/** 管理 Runtime 到当前 Server 的唯一连接、重连和工作区同步。 */
export class RuntimeConnection {
  private socket: WebSocket | undefined
  private online = false
  private stopped = false
  private connectionError = ''
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly config: Config,
    private readonly approvals: WriteApprovalQueue,
    private readonly events: LocalEvents,
    private readonly notifications?: NotificationService,
  ) {}

  /** 本地 UI 使用的连接状态与工作区快照。 */
  status() {
    const server = activeServer(this.config)
    return {
      online: this.online,
      ...(this.notifications
        ? {
            notifications: this.notifications.state(),
            browserFallback: this.notifications.browserFallback(),
          }
        : {}),
      runtimeVersion,
      paired: !!server.deviceToken,
      deviceId: server.deviceId,
      serverId: server.id,
      gateway: server.gateway,
      name: this.config.name,
      serverName: server.name,
      paused: server.paused,
      connectionError: this.connectionError,
      servers: this.config.servers.map((item) => ({
        id: item.id,
        name: item.name,
        gateway: item.gateway,
        deviceId: item.deviceId,
        paired: !!item.deviceToken,
        paused: item.paused,
        workspaceCount: item.workspaces.filter((grant) => grant.authorized).length,
      })),
      workspaces: serverWorkspaces(this.config).map(publicWs),
    }
  }

  /** 主动断开连接，清空未完成审批与重连任务。 */
  disconnect() {
    this.approvals.cancelAll()
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = undefined
    const previous = this.socket
    this.socket = undefined
    this.online = false
    this.connectionError = ''
    this.events.publish('status')
    previous?.close()
    if (previous) logger.info('gateway.disconnected')
  }

  /** 建立出站 WSS，设备凭据仅通过 TLS 或本机回环传输。 */
  connect() {
    const server = activeServer(this.config)
    if (this.stopped || server.paused || !server.deviceToken || this.socket) {
      logger.debug('gateway.connection.skipped', {
        code: this.stopped
          ? 'RUNTIME_STOPPED'
          : server.paused
            ? 'GATEWAY_PAUSED'
            : !server.deviceToken
              ? 'DEVICE_NOT_PAIRED'
              : 'CONNECTION_EXISTS',
      })
      return
    }
    this.connectionError = ''
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = undefined
    const wsURL = new URL(server.gateway)
    if (!['http:', 'https:'].includes(wsURL.protocol)) {
      logger.error('gateway.connection.rejected', { code: 'INVALID_GATEWAY_PROTOCOL' })
      return
    }
    if (wsURL.protocol === 'http:' && !['127.0.0.1', 'localhost'].includes(wsURL.hostname)) {
      logger.error('gateway.connection.rejected', { code: 'GATEWAY_HTTPS_REQUIRED' })
      return
    }
    wsURL.protocol = wsURL.protocol === 'https:' ? 'wss:' : 'ws:'
    wsURL.pathname = '/agent/connect'
    logger.debug('gateway.connecting')
    const connection = new WebSocket(wsURL.toString(), {
      headers: { Authorization: 'Bearer ' + server.deviceToken },
      maxPayload: RPC_MESSAGE_LIMIT_BYTES,
    })
    const connectionAbort = new AbortController()
    connection.once('close', () => connectionAbort.abort())
    this.socket = connection
    connection.on('open', () => {
      if (this.socket !== connection) return
      this.online = true
      this.events.publish('status')
      logger.info('gateway.connected')
      this.notifications?.emit('connectionChanged', 'RCM · 连接恢复', '已连接服务器')
      void this.sync()
    })
    connection.on('message', async (raw) => {
      if (this.socket !== connection) return
      try {
        const message: unknown = JSON.parse(raw.toString())
        const preference = NotificationPreferenceSchema.safeParse(message)
        if (
          preference.success &&
          this.notifications &&
          activeServer(this.config) === server &&
          connection.readyState === WebSocket.OPEN
        ) {
          const { id, enabled } = preference.data
          let applied = false
          try {
            await this.notifications.configureProfile(enabled)
            applied = true
          } catch {
            logger.warn('notification.preference_failed')
          }
          if (this.socket === connection && connection.readyState === WebSocket.OPEN)
            connection.send(
              JSON.stringify({
                kind: 'notification-preference-ack',
                id,
                applied,
                state: this.notifications.state(),
              }),
            )
          return
        }
        const task = TaskNotificationSchema.safeParse(message)
        if (task.success && this.notifications) {
          const accepted = this.notifications.task(task.data)
          if (this.socket === connection && connection.readyState === WebSocket.OPEN)
            connection.send(
              JSON.stringify({ kind: 'task-notification-ack', id: task.data.id, accepted }),
            )
          return
        }
        const response = await handleGatewayMessage(raw.toString(), {
          config: this.config,
          server,
          approvals: this.approvals,
          events: this.events,
          notifications: this.notifications,
          isConnected: () => this.socket === connection && connection.readyState === WebSocket.OPEN,
          connectionSignal: connectionAbort.signal,
          sendApproval: (event) => {
            if (this.socket !== connection || connection.readyState !== WebSocket.OPEN) return
            connection.send(JSON.stringify(event), (error) => {
              if (error)
                logger.error('gateway.approval_notification.failed', {
                  requestId: event.requestId,
                  approvalId: event.approvalId,
                  code: 'DEVICE_SEND_FAILED',
                })
            })
          },
        })
        if (response && this.socket === connection && connection.readyState === WebSocket.OPEN) {
          const requestId = typeof response.id === 'string' ? response.id : undefined
          connection.send(JSON.stringify(response), (error) => {
            if (error)
              logger.error('gateway.response.failed', {
                requestId,
                code: 'DEVICE_SEND_FAILED',
              })
          })
        }
      } catch (error: unknown) {
        logger.error('gateway.message.failed', {
          code: 'GATEWAY_MESSAGE_FAILED',
          error: summarizeError(error),
        })
      }
    })
    connection.on('close', (code) => {
      if (this.socket !== connection) return
      this.approvals.cancelAll()
      if (code === 4003)
        this.connectionError = '此服务器上的设备绑定已撤销，请解除失效绑定后重新配对。'
      this.online = false
      this.events.publish('status')
      this.socket = undefined
      if (code === 4003)
        this.notifications?.emit('deviceRevoked', 'RCM · 设备绑定失效', '请在 Runtime 中重新配对')
      else
        this.notifications?.emit('connectionChanged', 'RCM · 连接断开', 'Runtime 与服务器连接断开')
      if (code === 4003) logger.error('gateway.closed', { closeCode: code, code: 'DEVICE_REVOKED' })
      else logger.info('gateway.closed', { closeCode: code })
      if (!this.stopped && !server.paused && server.deviceToken && !this.connectionError) {
        const retryInMs = 3500
        logger.debug('gateway.reconnect.scheduled', { retryInMs })
        this.reconnectTimer = setTimeout(() => this.connect(), retryInMs)
      }
    })
    connection.on('unexpected-response', (_request, response) => {
      response.resume()
      if (this.socket !== connection) return
      logger.error('gateway.handshake.failed', {
        code: 'GATEWAY_HANDSHAKE_FAILED',
        httpStatus: response.statusCode,
      })
      if (response.statusCode === 401 || response.statusCode === 403) {
        this.connectionError = '服务器拒绝设备凭据，请先解除失效绑定，再重新配对。'
        this.events.publish('status')
      }
      this.approvals.cancelAll()
      connection.terminate()
    })
    connection.on('error', (error) => {
      if (this.socket === connection)
        logger.error('gateway.socket.failed', {
          code: 'GATEWAY_SOCKET_FAILED',
          error: summarizeError(error),
        })
    })
  }

  /** 向已连接的 Server 发送最新工作区授权快照。 */
  async sync() {
    if (!this.online || this.socket?.readyState !== WebSocket.OPEN) return
    const workspaces = serverWorkspaces(this.config).map(publicWs)
    this.socket.send(
      JSON.stringify({
        kind: 'hello',
        runtimeVersion,
        workspaces,
        ...(this.notifications ? { notifications: this.notifications.state() } : {}),
      }),
      (error) => {
        if (error) logger.error('gateway.sync.failed', { code: 'DEVICE_SEND_FAILED' })
        else logger.debug('gateway.sync.sent', { workspaceCount: workspaces.length })
      },
    )
  }

  /** 停止 Runtime 的连接管理，禁止后续自动重连。 */
  stop() {
    this.stopped = true
    this.disconnect()
  }
}
