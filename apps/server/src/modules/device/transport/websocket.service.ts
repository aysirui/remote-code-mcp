import type { IncomingMessage, Server as HttpServer } from 'node:http'
import { URL } from 'node:url'

import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  Optional,
} from '@nestjs/common'
import { HttpAdapterHost } from '@nestjs/core'

import { WebSocket, WebSocketServer } from 'ws'

import { RPC_MESSAGE_LIMIT_BYTES } from '@rcm/protocol'

import { DeviceAuthenticationService } from '../connection/authentication.service'
import { DeviceConnections } from '../connection/registry'
import { StaleDeviceConnectionError } from '../workspace/errors'

import { DeviceMessageDispatch } from './dispatch'

/**
 * 业务用途：设备 WebSocket 通信服务，维护 Server 与 Runtime 之间的长连接。
 *
 * 主要职责：处理 HTTP Upgrade、设备握手认证、心跳、消息接收及连接生命周期。
 * 职责边界：设备身份校验和连接注册由 connection 领域负责，消息业务处理交由 DeviceMessageDispatch。
 * 安全约束：仅接受有效认证连接，处理失效连接并隔离旧连接的消息和生命周期事件。
 */
@Injectable()
export class DeviceWebSocketService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(DeviceWebSocketService.name)
  private wss: WebSocketServer | undefined
  private http?: HttpServer
  private upgradeHandler:
    ((req: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => void) | undefined
  constructor(
    private readonly authentication: DeviceAuthenticationService,
    private readonly connections: DeviceConnections,
    private readonly dispatch: DeviceMessageDispatch,
    @Optional() private readonly httpAdapter?: HttpAdapterHost,
  ) {}
  /** NestJS 初始化完成后挂载升级握手，无需在 main.ts 手动装配。 */
  onApplicationBootstrap() {
    if (this.httpAdapter?.httpAdapter)
      this.attach(this.httpAdapter.httpAdapter.getHttpServer() as HttpServer)
  }

  /** 应用关闭时停止接受升级连接，并释放设备 WebSocket 与心跳。 */
  onApplicationShutdown() {
    const http = this.http
    if (this.upgradeHandler && http) http.off('upgrade', this.upgradeHandler)
    this.connections.close()
    this.wss?.close()
    this.wss = undefined
    this.http = undefined
    this.upgradeHandler = undefined
  }

  /** 为 HTTP Server 挂载设备 WSS 握手认证，验证设备凭据和账号状态。 */
  attach(http: HttpServer) {
    if (this.wss) return
    const wss = new WebSocketServer({ noServer: true, maxPayload: RPC_MESSAGE_LIMIT_BYTES })
    this.wss = wss
    this.http = http
    const upgradeHandler = async (
      req: IncomingMessage,
      socket: import('node:stream').Duplex,
      head: Buffer,
    ) => {
      const u = new URL(req.url || '', 'http://localhost')
      if (u.pathname !== '/agent/connect') {
        socket.destroy()
        return
      }
      try {
        const deviceId = await this.authentication.authenticate(req.headers.authorization || '')
        if (this.wss !== wss) {
          socket.destroy()
          return
        }
        wss.handleUpgrade(req, socket, head, (ws) => this.accept(ws, deviceId))
      } catch {
        this.logger.warn({ event: 'device.authentication_failed' })
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
        socket.destroy()
      }
    }
    this.upgradeHandler = upgradeHandler
    http.on('upgrade', upgradeHandler)
  }

  /** 接受设备连接并管理心跳、工作区同步及 RPC 响应关联。 */
  private accept(ws: WebSocket, deviceId: string) {
    this.connections.replace(deviceId, ws)
    this.logger.log({ event: 'device.connected', deviceId })
    let alive = true
    ws.on('pong', () => {
      alive = true
    })
    const interval = setInterval(() => {
      if (!alive) {
        this.logger.warn({ event: 'device.heartbeat_timeout', deviceId })
        ws.terminate()
        return
      }
      alive = false
      ws.ping()
    }, 25000)
    // 同一连接的 hello 按接收顺序串行执行，防止异步查询导致旧快照最后覆盖新快照。
    let helloQueue = Promise.resolve()
    ws.on('message', (raw) => {
      // 旧 WebSocket 即使迟到消息，也不得覆盖当前设备连接的状态或 RPC 结果。
      if (!this.connections.isCurrent(deviceId, ws)) return
      let m: unknown
      try {
        m = JSON.parse(raw.toString())
      } catch {
        this.logger.warn({ event: 'device.invalid_message', deviceId, errorType: 'SyntaxError' })
        return
      }
      const handle = async () => {
        if (!this.connections.isCurrent(deviceId, ws)) return
        try {
          if (!m || typeof m !== 'object' || !('kind' in m)) return
          await this.dispatch.handle(deviceId, ws, m)
        } catch (e) {
          if (e instanceof StaleDeviceConnectionError) return
          // 不输出 Runtime 异常正文，避免路径或参数进入服务端日志。
          this.logger.warn({
            event: 'device.invalid_message',
            deviceId,
            errorType: e instanceof Error ? e.name : 'UnknownError',
          })
        }
      }
      if (m && typeof m === 'object' && 'kind' in m && m.kind === 'hello') {
        helloQueue = helloQueue.then(handle, handle)
      } else {
        void handle()
      }
    })
    ws.on('close', (code) => {
      this.logger.log({ event: 'device.disconnected', deviceId, code })
      clearInterval(interval)
      this.connections.remove(deviceId, ws)
      this.dispatch.disconnect(deviceId, ws)
    })
    // 协议错误（包括超过消息上限）由 ws 关闭该连接，记录类型供排查。
    ws.on('error', (error) =>
      this.logger.warn({ event: 'device.socket_error', deviceId, errorType: error.name }),
    )
  }
}
