import { Injectable, Logger } from '@nestjs/common'

import { WebSocket } from 'ws'

import type { CardRef } from '@rcm/bot-sdk/cards'
import {
  ApprovalClosedSchema,
  type ApprovalEvent,
  type ApprovalNotice,
  type RpcRequest,
} from '@rcm/protocol'

import { BotBindingService } from '../../notification/channels/bot/binding.service'
import { BotCardService } from '../../notification/channels/bot/card.service'
import type { ApprovalRecipient } from '../../notification/channels/bot/types'

/** 连接身份和卡片关联均仅在当前 RPC 内存中有效。 */
export interface ApprovalRoute {
  socket: WebSocket
  current: () => boolean
  /** 由原 RPC 绑定的工作区授权复核，不依赖 Device 服务实现。 */
  authorize: (recipient: ApprovalRecipient) => Promise<boolean>
  /** 原始 RPC 授权的设备及其控制台显示名，只用于通知。 */
  deviceName: string
  recipients: ApprovalRecipient[]
  deadlineAt: number
  workspaceId: string
  operation: RpcRequest['operation']
  approvalId?: string
  expiresAt?: number
  deliveries?: Array<Promise<CardRef | undefined>>
  closedStatus?: Extract<ApprovalEvent, { kind: 'approval-closed' }>['status']
  settlements?: Array<Promise<CardRef | undefined>>
  /** 当前卡片决定等待 Runtime 结算的回调，同一审批只允许一次转发在途。 */
  confirm?: (status?: Extract<ApprovalEvent, { kind: 'approval-closed' }>['status']) => void
}

/**
 * 业务用途：审批路由服务，协调设备 RPC 请求与外部 Bot 审批交互。
 *
 * 主要职责：关联原始请求、设备连接和审批卡片，复核审批授权，转发决定并结算卡片状态。
 * 职责边界：Bot 卡片投递及更新由通知领域负责，实际审批和执行结果以 Runtime 确认为准。
 * 安全约束：审批绑定原始请求及连接，决定转发前复核授权，避免重复或失效审批。
 */
@Injectable()
export class ApprovalService {
  private readonly logger = new Logger(ApprovalService.name)
  private readonly approvalRoutes = new Map<string, ApprovalRoute>()
  constructor(
    private readonly bindings: BotBindingService,
    private readonly channels: BotCardService,
  ) {}
  register(id: string, route: ApprovalRoute) {
    this.approvalRoutes.set(id, route)
    return route
  }
  finish(id: string) {
    const route = this.approvalRoutes.get(id)
    this.close(id, route?.expiresAt && route.expiresAt <= Date.now() ? 'expired' : 'cancelled')
  }
  acceptClosed(message: unknown, socket: WebSocket) {
    const event = ApprovalClosedSchema.parse(message)
    const route = this.approvalRoutes.get(event.requestId)
    if (route?.socket === socket && route.current() && route.approvalId === event.approvalId) {
      this.logger.log({
        event: 'approval.closed',
        requestId: event.requestId,
        approvalId: event.approvalId,
        workspaceId: route.workspaceId,
        status: event.status,
      })
      this.close(event.requestId, event.status, true)
    } else {
      this.logger.warn({
        event: 'approval.closed_ignored',
        requestId: event.requestId,
        approvalId: event.approvalId,
      })
    }
  }
  /** 仅为原始 RPC 及原始连接发卡；连接、工作区和绑定在提交决定前再次核验。 */
  async notice(notice: ApprovalNotice, socket: WebSocket, deviceId: string) {
    const { requestId, approvalId, expiresAt } = notice
    const route = this.approvalRoutes.get(requestId)
    if (
      !route ||
      route.socket !== socket ||
      !route.current() ||
      route.approvalId ||
      expiresAt <= Date.now() ||
      expiresAt > route.deadlineAt
    )
      return
    const trace = { requestId, approvalId, workspaceId: route.workspaceId, deviceId }
    this.logger.log({ event: 'approval.notice_received', ...trace })
    route.approvalId = approvalId
    route.expiresAt = expiresAt
    const channels = this.channels
    route.deliveries = route.recipients.map((recipient) =>
      channels
        .deliver(recipient, notice, route.deviceName, async (approved) => {
          const fields = { ...trace, channel: recipient.channel, approved }
          try {
            const authorized = await route.authorize(recipient)
            const current = await this.bindings.isCurrent(recipient)
            if (
              !authorized ||
              !current ||
              this.approvalRoutes.get(requestId) !== route ||
              !route.current() ||
              socket.readyState !== WebSocket.OPEN ||
              expiresAt <= Date.now() ||
              route.confirm
            ) {
              this.logger.warn({
                event: 'approval.answer_rejected',
                ...fields,
                reason: 'ROUTE_OR_BINDING_INACTIVE_OR_BUSY',
              })
              return false
            }
            // 发送成功不等于审批成功。仅原连接的 approval-closed 能确认决定；
            // 每个 RPC 独立等待，超时释放在途标记，允许仍有效的卡片再次点击。
            return await new Promise<boolean>((resolve) => {
              const startedAt = Date.now()
              const finish = (
                status?: Extract<ApprovalEvent, { kind: 'approval-closed' }>['status'],
              ) => {
                clearTimeout(timer)
                if (route.confirm === finish) route.confirm = undefined
                const accepted = status === (approved ? 'approved' : 'denied')
                const result = { ...fields, status, durationMs: Date.now() - startedAt }
                if (accepted) this.logger.log({ event: 'approval.answer_confirmed', ...result })
                else this.logger.warn({ event: 'approval.answer_unconfirmed', ...result })
                resolve(accepted)
              }
              const timer = setTimeout(
                () => finish(),
                Math.min(5000, Math.max(1, expiresAt - Date.now())),
              )
              route.confirm = finish
              try {
                socket.send(
                  JSON.stringify({ kind: 'approval-answer', requestId, approvalId, approved }),
                  (error) => {
                    if (error && route.confirm === finish) {
                      this.logger.warn({ event: 'approval.forward_failed', ...fields })
                      finish()
                    }
                  },
                )
                this.logger.log({ event: 'approval.answer_forwarded', ...fields })
              } catch {
                this.logger.warn({ event: 'approval.forward_failed', ...fields })
                finish()
              }
            })
          } catch {
            this.logger.warn({
              event: 'approval.answer_rejected',
              ...fields,
              reason: 'AUTHORIZATION_CHECK_FAILED',
            })
            return false
          }
        })
        .catch(() => {
          this.logger.warn({
            event: 'approval.delivery_failed',
            requestId,
            channel: recipient.channel,
          })
          return undefined
        }),
    )
  }

  /** 先清理路由；即使结算早于卡片发出，投递完成后也要同步结果。 */
  close(
    requestId: string,
    status: Extract<ApprovalEvent, { kind: 'approval-closed' }>['status'] = 'cancelled',
    confirmedByRuntime = false,
  ) {
    const route = this.approvalRoutes.get(requestId)
    if (!route) return
    this.approvalRoutes.delete(requestId)
    route.confirm?.(confirmedByRuntime ? status : undefined)
    route.closedStatus = status
    route.settlements = (route.deliveries ?? []).map((delivery) =>
      delivery
        .then(async (ref) => {
          if (!ref) return undefined
          await this.channels.close(ref, status)
          return ref
        })
        .catch(() => {
          this.logger.warn({ event: 'approval.update_failed', requestId })
          return undefined
        }),
    )
  }
}
