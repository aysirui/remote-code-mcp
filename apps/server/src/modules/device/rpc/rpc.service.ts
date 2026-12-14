import { HttpException, Injectable, Logger } from '@nestjs/common'

import { WebSocket } from 'ws'

import type { RpcRequest, RuntimeSettings } from '@rcm/protocol'

import { uid } from '../../../common/security'
import { ApprovalService } from '../../approval/routing/approval.service'
import { OperationAuditService } from '../../audit/operation/operation.service'
import { BotBindingService } from '../../notification/channels/bot/binding.service'
import { BotResultService } from '../../notification/channels/bot/result.service'
import { DeviceConnections } from '../connection/registry'

import { recordDeviceOperation } from './audit'
import { RpcAuthorizationService } from './authorization.service'
import { DeviceRpcError } from './errors'
import type { RpcContext } from './operations/context'
import { rpcOperationHandler } from './operations/dispatch'
import { DeviceRpcPending } from './pending'

/**
 * 业务用途：设备 RPC 编排服务，为 Server 与 Runtime 之间的远程工具调用提供统一入口。
 *
 * 主要职责：复核工作区授权和运行配置，调度领域处理器、审批路由及请求响应，记录执行结果和操作审计。
 * 职责边界：授权、待处理请求、专属操作处理及审计由相应组件负责，实际工具执行留在 Runtime。
 * 安全约束：请求响应与设备连接及授权上下文关联，遵循超时和授权复核规则，不绕过 Runtime 安全策略。
 */
@Injectable()
export class DeviceRpcService {
  private readonly logger = new Logger(DeviceRpcService.name)
  constructor(
    private readonly authorization: RpcAuthorizationService,
    private readonly connections: DeviceConnections,
    private readonly rpc: DeviceRpcPending,
    private readonly approvals: ApprovalService,
    private readonly bindings: BotBindingService,
    private readonly results: BotResultService,
    private readonly audit: OperationAuditService,
  ) {}
  /** 查询当前已授权工作区的有效运行配置。 */
  async runtimeSettings(userId: string, workspaceId: string, operation: RpcRequest['operation']) {
    try {
      return (await this.authorization.authorize(userId, workspaceId, operation)).settings
    } catch (error) {
      if (error instanceof HttpException) throw new DeviceRpcError(error.message)
      throw error
    }
  }

  /** 参数正文仅用于当前 RPC 和临时通知，不进入持久化审计。 */
  async execute(
    userId: string,
    clientId: string,
    workspaceId: string,
    operation: RpcRequest['operation'],
    payload: unknown,
    settingsSnapshot?: RuntimeSettings,
  ) {
    const operationId = uid()
    const startedAt = Date.now()
    let deviceId: string | undefined
    const context: RpcContext = {
      operationId,
      operation,
      payload,
      deviceName: '',
      workspaceName: workspaceId,
      recipients: [],
      status: 'failed',
    }
    const handler = rpcOperationHandler(operation)
    this.logger.debug({ event: 'rpc.started', requestId: operationId, workspaceId, operation })
    try {
      const device = await this.authorization.authorize(userId, workspaceId, operation)
      deviceId = device.id
      const socket = this.connections.get(deviceId)
      if (!socket || socket.readyState !== WebSocket.OPEN)
        throw new DeviceRpcError('DEVICE_OFFLINE')
      const settings = settingsSnapshot ?? device.settings
      handler.validate?.(context, settings)
      const timeoutMs =
        handler.timeout?.(settings, operation) ??
        Math.max(settings.rpcTimeoutMs, settings.approvalTimeoutMs)
      const recipients = await this.bindings.recipients(userId).catch(() => {
        this.logger.warn({ event: 'approval.recipients_failed', requestId: operationId })
        return []
      })
      if (!this.connections.isCurrent(deviceId, socket) || socket.readyState !== WebSocket.OPEN)
        throw new DeviceRpcError('DEVICE_OFFLINE')
      const request: RpcRequest = {
        kind: 'request',
        version: 2,
        id: operationId,
        workspaceId,
        operation,
        payload,
        deadlineAt: Date.now() + timeoutMs,
        settings,
        ...(recipients.length ? { notifyApproval: true } : {}),
      }
      context.recipients = recipients
      context.deviceName = device.name
      context.workspaceName = device.workspaceName ?? workspaceId
      if (recipients.length)
        context.route = this.approvals.register(request.id, {
          socket,
          current: () => this.connections.isCurrent(device.id, socket),
          authorize: async (recipient) =>
            (await this.authorization.authorize(recipient.userId, workspaceId, operation)).id ===
            device.id,
          deviceName: device.name,
          recipients,
          deadlineAt: request.deadlineAt,
          workspaceId,
          operation,
        })
      this.logger.debug({
        event: 'rpc.dispatched',
        requestId: operationId,
        deviceId,
        operation,
        timeoutMs,
        commandTimeoutMs: settings.commandTimeoutMs,
      })
      const result = await this.rpc.send(
        socket,
        deviceId,
        request,
        timeoutMs,
        (command, execution, gitInfo) => {
          context.commandAudit = command
          context.commandExecution = execution
          context.gitExecution = gitInfo
        },
      )
      const data = handler.result ? handler.result(context, result) : result
      context.status = 'success'
      return data
    } catch (error) {
      if (error instanceof DeviceRpcError) {
        context.errorCode = error.message
        throw handler.failure?.(context, error, deviceId !== undefined) ?? error
      }
      const candidate = error instanceof HttpException ? error.message : ''
      context.errorCode = ['WORKSPACE_NOT_FOUND', 'PERMISSION_DENIED', 'DEVICE_REVOKED'].includes(
        candidate,
      )
        ? candidate
        : 'EXECUTION_FAILED'
      throw new DeviceRpcError(context.errorCode)
    } finally {
      this.approvals.finish(operationId)
      const fields = {
        event: 'rpc.completed',
        requestId: operationId,
        deviceId,
        workspaceId,
        operation,
        status: context.status,
        errorCode: context.errorCode,
        durationMs: Date.now() - startedAt,
      }
      if (context.status === 'failed') this.logger.warn(fields)
      else this.logger.log(fields)
      handler.completed?.(context, this.results, this.logger)
      await recordDeviceOperation(this.audit, {
        operationId,
        userId,
        deviceId,
        workspaceId,
        clientId,
        operation,
        status: context.status,
        durationMs: Date.now() - startedAt,
        errorCode: context.errorCode,
        exitCode: context.commandExitCode,
        commandAudit: context.commandAudit,
      })
    }
  }
}
