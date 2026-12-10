import { Injectable } from '@nestjs/common'

import type { WebSocket } from 'ws'

import { ApprovalNoticeSchema } from '@rcm/protocol'

import { ApprovalService } from '../../approval/routing/approval.service'
import { DeviceConnections } from '../connection/registry'
import { DeviceNotifications } from '../notifications/notification.service'
import { DeviceRpcPending } from '../rpc/pending'
import { WorkspaceSynchronizationService } from '../workspace/synchronization.service'

import { handleHello } from './handlers/hello'

/** 设备消息分发服务：将当前已认证连接的 hello、RPC 响应、审批及通知回执交给对应领域处理，并在断连时清理关联状态。不负责具体工具执行。 */
@Injectable()
export class DeviceMessageDispatch {
  constructor(
    private readonly synchronization: WorkspaceSynchronizationService,
    private readonly connections: DeviceConnections,
    private readonly rpc: DeviceRpcPending,
    private readonly approvals: ApprovalService,
    private readonly notifications: DeviceNotifications,
  ) {}
  async handle(deviceId: string, socket: WebSocket, message: { kind: unknown }) {
    if (!this.connections.isCurrent(deviceId, socket)) return
    switch (message.kind) {
      case 'hello':
        return handleHello(
          this.synchronization,
          this.connections,
          this.notifications,
          deviceId,
          socket,
          message,
        )
      case 'response':
        return this.rpc.accept(message, deviceId, socket)
      case 'approval-notice':
        return this.approvals.notice(ApprovalNoticeSchema.parse(message), socket, deviceId)
      case 'approval-closed':
        return this.approvals.acceptClosed(message, socket)
      case 'notification-preference-ack':
      case 'task-notification-ack':
        return this.notifications.accept(deviceId, socket, message)
    }
  }
  disconnect(deviceId: string, socket: WebSocket) {
    this.notifications.disconnect(deviceId, socket)
    this.rpc.disconnect(deviceId, socket)
  }
}
