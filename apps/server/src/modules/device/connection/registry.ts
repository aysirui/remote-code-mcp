import { Injectable } from '@nestjs/common'

import { WebSocket } from 'ws'

/** 设备实时连接注册表：维护设备与当前 WebSocket 的唯一映射，提供在线状态查询、连接替换和断开清理。旧连接不得移除新连接。 */
@Injectable()
export class DeviceConnections {
  private readonly sockets = new Map<string, WebSocket>()
  get(id: string) {
    return this.sockets.get(id)
  }
  isCurrent(id: string, socket: WebSocket) {
    return this.get(id) === socket
  }
  isOnline(id: string) {
    return this.get(id)?.readyState === WebSocket.OPEN
  }
  replace(id: string, socket: WebSocket) {
    this.sockets.get(id)?.close(4001, 'Replaced')
    this.sockets.set(id, socket)
  }
  remove(id: string, socket: WebSocket) {
    if (this.isCurrent(id, socket)) this.sockets.delete(id)
  }
  disconnect(id: string) {
    this.get(id)?.close(4003, 'Device revoked')
  }
  close() {
    for (const socket of this.sockets.values()) socket.terminate()
    this.sockets.clear()
  }
}
