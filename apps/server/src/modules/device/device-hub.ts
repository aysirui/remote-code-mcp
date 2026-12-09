import type { IncomingMessage, Server as HttpServer } from 'node:http'
import { URL } from 'node:url'

import {
  HttpException,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  Optional,
} from '@nestjs/common'
import { HttpAdapterHost } from '@nestjs/core'

import { and, eq, inArray } from 'drizzle-orm'
import { WebSocket, WebSocketServer } from 'ws'

import type { CardRef } from '@rcm/bot-sdk/cards'
import type { ApprovalEvent, ApprovalNotice } from '@rcm/protocol'
import {
  ApprovalClosedSchema,
  ApprovalNoticeSchema,
  COMMAND_MAX_TIMEOUT_MS,
  type CommandAudit,
  type CommandExecutionInfo,
  formatApprovalCommand,
  type GitExecutionInfo,
  operationOutcome,
  PARTIAL_RESULT_CODE,
  RPC_MESSAGE_LIMIT_BYTES,
  type RpcRequest,
  type RuntimeSettings,
  ToolInputs,
  ToolOutputs,
} from '@rcm/protocol'

import { hash, uid } from '../../common/security'
import { operationLogs } from '../../infrastructure/database/schema'
import { Store } from '../../infrastructure/database/store'

import { ApprovalChannelService, type ApprovalRecipient } from './approval-channel.service'
import { authenticateDevice } from './device-auth'
import { recordDeviceOperation } from './device-operation-audit'
import { authorizeDeviceRpc } from './device-rpc-authorization'
import { DeviceRpcError, DeviceRpcPending } from './device-rpc-pending'
import { StaleDeviceConnectionError, synchronizeDeviceHello } from './device-workspace-sync'
import { FileTransfers } from './file-transfers'

/** 连接身份和卡片关联均仅在当前 RPC 内存中有效。 */
interface ApprovalRoute {
  socket: WebSocket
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

/** 设备通道与 RPC 路由服务；不持久化任何工具参数或执行结果正文。 */
@Injectable()
export class DeviceHub implements OnApplicationBootstrap, OnApplicationShutdown {
  /** 传输地址与设备流仅驻留在当前 Server 实例内。 */
  readonly files = new FileTransfers()
  private readonly logger = new Logger(DeviceHub.name)
  private sockets = new Map<string, WebSocket>()
  private wss: WebSocketServer | undefined
  private upgradeHandler:
    ((req: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => void) | undefined
  private readonly rpc = new DeviceRpcPending()
  private readonly approvalRoutes = new Map<string, ApprovalRoute>()

  constructor(
    public store: Store,
    @Optional() private readonly httpAdapter?: HttpAdapterHost,
    @Optional() private readonly channels?: ApprovalChannelService,
  ) {}

  /** NestJS 初始化完成后挂载升级握手，无需在 main.ts 手动装配。 */
  onApplicationBootstrap() {
    if (this.httpAdapter?.httpAdapter)
      this.attach(this.httpAdapter.httpAdapter.getHttpServer() as HttpServer)
  }

  /** 应用关闭时停止接受升级连接，并释放设备 WebSocket 与心跳。 */
  onApplicationShutdown() {
    this.files.close()
    const http = this.httpAdapter?.httpAdapter?.getHttpServer() as HttpServer | undefined
    if (this.upgradeHandler && http) http.off('upgrade', this.upgradeHandler)
    for (const socket of this.sockets.values()) socket.terminate()
    this.sockets.clear()
    this.wss?.close()
    this.wss = undefined
    this.upgradeHandler = undefined
  }

  /** 检查指定设备是否保持有效 WebSocket 连接。 */
  isOnline(id: string) {
    return this.sockets.get(id)?.readyState === WebSocket.OPEN
  }

  /** 查询当前已授权工作区的有效运行配置。 */
  async runtimeSettings(userId: string, workspaceId: string, operation: RpcRequest['operation']) {
    try {
      return (await authorizeDeviceRpc(this.store, userId, workspaceId, operation)).settings
    } catch (error) {
      if (error instanceof HttpException) throw new DeviceRpcError(error.message)
      throw error
    }
  }

  /** 核对归属后签发一次性地址；领取时复查原 OAuth 授权，执行时再核对工作区权限。 */
  async prepareFileTransfer(
    userId: string,
    clientId: string,
    workspaceId: string,
    operation: 'file.read' | 'file.write',
    payload: Record<string, unknown>,
    publicUrl: string,
    authorizeTransfer: () => Promise<void>,
  ) {
    let settings: RuntimeSettings
    try {
      const device = await authorizeDeviceRpc(this.store, userId, workspaceId, operation)
      settings = device.settings
      if (!this.isOnline(device.id)) throw new DeviceRpcError('DEVICE_OFFLINE')
    } catch (error) {
      if (error instanceof HttpException) throw new DeviceRpcError(error.message)
      throw error
    }
    if (operation === 'file.write' && Number(payload.size) > settings.fileBinaryLimitBytes)
      throw new DeviceRpcError('FILE_TOO_LARGE')
    const run = (transfer: { id: string; key: string }) =>
      this.execute(userId, clientId, workspaceId, operation, { ...payload, transfer }, settings)
    return this.files.prepare(
      operation === 'file.read'
        ? { method: 'GET', authorizeTransfer, run }
        : { method: 'PUT', authorizeTransfer, size: Number(payload.size), run },
      publicUrl,
      settings,
    )
  }

  /** 为 HTTP Server 挂载设备 WSS 握手认证，验证设备凭据和账号状态。 */
  attach(http: HttpServer) {
    if (this.wss) return
    const wss = new WebSocketServer({ noServer: true, maxPayload: RPC_MESSAGE_LIMIT_BYTES })
    this.wss = wss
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
        const deviceId = await authenticateDevice(this.store, req.headers.authorization || '')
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
    this.sockets.get(deviceId)?.close(4001, 'Replaced')
    this.sockets.set(deviceId, ws)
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
      if (this.sockets.get(deviceId) !== ws) return
      let m: unknown
      try {
        m = JSON.parse(raw.toString())
      } catch {
        this.logger.warn({ event: 'device.invalid_message', deviceId, errorType: 'SyntaxError' })
        return
      }
      const handle = async () => {
        if (this.sockets.get(deviceId) !== ws) return
        try {
          if (!m || typeof m !== 'object' || !('kind' in m)) return
          if (m.kind === 'hello') {
            const revokedIds = await synchronizeDeviceHello(
              this.store,
              deviceId,
              m,
              () => this.sockets.get(deviceId) === ws,
            )
            // 校验失败不发送空撤销列表，避免 Runtime 将失败误认为同步成功。
            if (
              revokedIds !== null &&
              this.sockets.get(deviceId) === ws &&
              ws.readyState === WebSocket.OPEN
            ) {
              ws.send(JSON.stringify({ kind: 'workspace-revocations', ids: [...revokedIds] }))
            }
            return
          }
          if (m.kind === 'response') {
            this.rpc.accept(m, deviceId, ws)
          }
          if (m.kind === 'approval-notice')
            await this.approvalNotice(ApprovalNoticeSchema.parse(m), ws, deviceId)
          if (m.kind === 'approval-closed') {
            const event = ApprovalClosedSchema.parse(m)
            const route = this.approvalRoutes.get(event.requestId)
            if (route?.socket === ws && route.approvalId === event.approvalId) {
              this.logger.log({
                event: 'approval.closed',
                requestId: event.requestId,
                approvalId: event.approvalId,
                workspaceId: route.workspaceId,
                status: event.status,
              })
              this.closeApproval(event.requestId, event.status, true)
            } else {
              this.logger.warn({
                event: 'approval.closed_ignored',
                requestId: event.requestId,
                approvalId: event.approvalId,
              })
            }
          }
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
      if (this.sockets.get(deviceId) === ws) this.sockets.delete(deviceId)
      this.rpc.disconnect(deviceId, ws)
    })
    // 协议错误（包括超过消息上限）由 ws 关闭该连接，记录类型供排查。
    ws.on('error', (error) =>
      this.logger.warn({ event: 'device.socket_error', deviceId, errorType: error.name }),
    )
  }

  /** 由管理员或用户主动撤销设备连接。 */
  disconnect(deviceId: string) {
    this.sockets.get(deviceId)?.close(4003, 'Device revoked')
  }

  /** 仅为原始 RPC 及原始连接发卡；连接、工作区和绑定在提交决定前再次核验。 */
  private async approvalNotice(notice: ApprovalNotice, socket: WebSocket, deviceId: string) {
    const { requestId, approvalId, expiresAt } = notice
    const route = this.approvalRoutes.get(requestId)
    if (
      !this.channels ||
      !route ||
      route.socket !== socket ||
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
            const currentDevice = await authorizeDeviceRpc(
              this.store,
              recipient.userId,
              route.workspaceId,
              route.operation,
            )
            const current = await channels.isCurrent(recipient)
            if (
              currentDevice.id !== deviceId ||
              !current ||
              this.approvalRoutes.get(requestId) !== route ||
              this.sockets.get(deviceId) !== socket ||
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
  private closeApproval(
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
          await this.channels?.close(ref, status)
          return ref
        })
        .catch(() => {
          this.logger.warn({ event: 'approval.update_failed', requestId })
          return undefined
        }),
    )
  }

  /**
   * 根据调用方提交的请求编号生成最终验收通知。查询限定为当前账号、OAuth 客户端、
   * 已授权工作区及其设备，结果以 Server 记录为准。
   */
  async reportCommandVerification(
    userId: string,
    clientId: string,
    workspaceId: string,
    requestIds: string[],
  ) {
    const startedAt = Date.now()
    const device = await authorizeDeviceRpc(this.store, userId, workspaceId, 'command.run').catch(
      (error: unknown) => {
        if (error instanceof HttpException) throw new DeviceRpcError(error.message)
        throw error
      },
    )
    const ids = [...new Set(requestIds)]
    const rows = await this.store.db
      .select({
        requestId: operationLogs.operationId,
        status: operationLogs.status,
        commandSummary: operationLogs.commandSummary,
        errorCode: operationLogs.errorCode,
        exitCode: operationLogs.exitCode,
      })
      .from(operationLogs)
      .where(
        and(
          inArray(operationLogs.operationId, ids),
          eq(operationLogs.userId, userId),
          eq(operationLogs.clientId, clientId),
          eq(operationLogs.workspaceId, workspaceId),
          eq(operationLogs.deviceId, device.id),
          eq(operationLogs.toolName, 'command_run'),
        ),
      )
    const byId = new Map(rows.map((row) => [row.requestId, row]))
    const steps = ids.map((id) => {
      const step = byId.get(id)
      if (!step) throw new DeviceRpcError('VERIFICATION_RESULTS_NOT_FOUND')
      return step
    })
    const failures = steps.filter((step) => step.status === 'failed')
    const failedCount = failures.length
    if (failedCount === 0) return { failedCount, notification: 'not_needed' as const }
    const channels = this.channels
    const recipients = await channels?.recipients(userId)
    if (!channels || !recipients?.length)
      return { failedCount, notification: 'no_recipients' as const }

    // 失败请求集合决定报告编号。复用唯一约束，避免重试、乱序或并发提交造成重复推送。
    const reportId =
      'verification-' +
      hash(
        failures
          .map((row) => row.requestId)
          .sort()
          .join(','),
      ).slice(0, 35)
    try {
      await this.store.logOperation({
        operationId: reportId,
        userId,
        deviceId: device.id,
        workspaceId,
        clientId,
        toolName: 'command_report_verification',
        operationType: 'command',
        status: 'failed',
        durationMs: Date.now() - startedAt,
      })
    } catch (error: unknown) {
      const cause = error instanceof Error ? (error.cause ?? error) : error
      if (cause && typeof cause === 'object' && 'code' in cause && cause.code === 'ER_DUP_ENTRY')
        return { failedCount, notification: 'already_reported' as const }
      throw error
    }
    const notice = { deviceName: device.name, workspaceName: device.workspaceName, failures }
    for (const recipient of recipients) {
      void channels.notifyCommandVerification(recipient, notice).catch(() => {
        this.logger.warn({
          event: 'command.verification_notification_failed',
          requestId: reportId,
          channel: recipient.channel,
        })
      })
    }
    return { failedCount, notification: 'queued' as const }
  }

  /**
   * 执行远程 RPC，记录元数据及 Runtime 生成的脱敏命令。
   * payload 只用于转发到 Runtime，绝不传给持久化日志方法。
   */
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
    let status: 'success' | 'failed' = 'failed'
    let errorCode: string | undefined
    let commandAudit: CommandAudit | undefined
    let commandExecution: CommandExecutionInfo | undefined
    let commandExitCode: number | null | undefined
    let commandRecipients: ApprovalRecipient[] = []
    let commandDeviceName = ''
    let commandWorkspaceName = workspaceId
    let commandRoute: ApprovalRoute | undefined
    let gitExecution: GitExecutionInfo | undefined
    let gitFileCount: number | undefined
    let gitSkippedFileCount: number | undefined
    const isGitOperation = operation.startsWith('git.')
    let gitRecipients: ApprovalRecipient[] = []
    let gitDeviceName = ''
    let gitWorkspaceName = workspaceId
    let gitRoute: ApprovalRoute | undefined
    // 与 Runtime requestId 使用相同编号，不记录工具参数和结果。
    this.logger.debug({ event: 'rpc.started', requestId: operationId, workspaceId, operation })
    try {
      const device = await authorizeDeviceRpc(this.store, userId, workspaceId, operation)
      deviceId = device.id
      const socket = this.sockets.get(deviceId)
      if (!socket || socket.readyState !== WebSocket.OPEN)
        throw new DeviceRpcError('DEVICE_OFFLINE')
      const settings = settingsSnapshot ?? device.settings
      // 文本写入在发送设备消息前按当前工作区限制校验原始 UTF-8 字节数。
      if (
        operation === 'file.write' &&
        payload &&
        typeof payload === 'object' &&
        'content' in payload &&
        typeof payload.content === 'string' &&
        Buffer.byteLength(payload.content, 'utf8') > settings.fileTextLimitBytes
      )
        throw new DeviceRpcError('FILE_TOO_LARGE')
      // Server 不接受 MCP 参数覆盖配置；命令需为本机登记项保留完整执行预算。
      const timeoutMs =
        operation === 'command.run'
          ? settings.approvalTimeoutMs + COMMAND_MAX_TIMEOUT_MS + 15_000
          : Math.max(settings.rpcTimeoutMs, settings.approvalTimeoutMs)
      const recipients =
        (await this.channels?.recipients(userId).catch(() => {
          this.logger.warn({ event: 'approval.recipients_failed', requestId: operationId })
          return []
        })) ?? []
      if (this.sockets.get(deviceId) !== socket || socket.readyState !== WebSocket.OPEN)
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
      if (operation === 'command.run') {
        commandRecipients = recipients
        commandDeviceName = device.name
        commandWorkspaceName = device.workspaceName ?? workspaceId
      }
      if (isGitOperation) {
        gitRecipients = recipients
        gitDeviceName = device.name
        gitWorkspaceName = device.workspaceName ?? workspaceId
      }
      if (recipients.length) {
        this.approvalRoutes.set(request.id, {
          socket,
          deviceName: device.name,
          recipients,
          deadlineAt: request.deadlineAt,
          workspaceId,
          operation,
        })
        if (operation === 'command.run') commandRoute = this.approvalRoutes.get(request.id)
        if (isGitOperation) gitRoute = this.approvalRoutes.get(request.id)
      }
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
          if (isGitOperation) gitExecution = gitInfo
          if (operation === 'command.run') {
            commandAudit = command
            commandExecution = execution
          }
        },
      )
      if (operation === 'command.run') {
        const parsed = ToolOutputs['command.run'].safeParse(result)
        if (!parsed.success) throw new DeviceRpcError('INVALID_TOOL_RESULT')
        commandExitCode = parsed.data.exitCode
        status = 'success'
        return { ...parsed.data, requestId: operationId }
      }
      if (operation === 'file.search') {
        const parsed = ToolOutputs['file.search'].safeParse(result)
        if (parsed.success && !parsed.data.complete) errorCode = PARTIAL_RESULT_CODE
      }
      if (operation === 'git.diff') {
        const parsed = ToolOutputs['git.diff'].safeParse(result)
        if (parsed.success) {
          gitFileCount = parsed.data.fileCount
          gitSkippedFileCount = parsed.data.skippedFileCount
          if (!parsed.data.complete) errorCode = PARTIAL_RESULT_CODE
        }
      }
      if (operation === 'git.commit') {
        const parsed = ToolOutputs['git.commit'].safeParse(result)
        if (parsed.success) gitFileCount = parsed.data.committed.length
      }
      status = 'success'
      return result
    } catch (error) {
      if (error instanceof DeviceRpcError) {
        errorCode = error.message
        commandExitCode = error.commandResult?.exitCode
        throw operation === 'command.run' && deviceId
          ? new DeviceRpcError(errorCode, error.commandResult, operationId)
          : error
      }
      const candidate = error instanceof HttpException ? error.message : ''
      errorCode = ['WORKSPACE_NOT_FOUND', 'PERMISSION_DENIED', 'DEVICE_REVOKED'].includes(candidate)
        ? candidate
        : 'EXECUTION_FAILED'
      throw new DeviceRpcError(errorCode)
    } finally {
      const route = this.approvalRoutes.get(operationId)
      this.closeApproval(
        operationId,
        route?.expiresAt && route.expiresAt <= Date.now() ? 'expired' : 'cancelled',
      )
      const fields = {
        event: 'rpc.completed',
        requestId: operationId,
        deviceId,
        workspaceId,
        operation,
        status,
        errorCode,
        durationMs: Date.now() - startedAt,
      }
      if (status === 'failed') this.logger.warn(fields)
      else this.logger.log(fields)
      // 自动执行只提醒异常。常规验证的非零退出留给调用方，人工审批结果仍结算原卡。
      const blocked =
        errorCode === 'COMMAND_SAFETY_DENIED' || errorCode === 'SHELL_EXECUTABLE_DENIED'
      const approved =
        commandExecution?.mode === 'approved' || commandRoute?.closedStatus === 'approved'
      const verification = commandExecution?.verification || commandExecution?.mode === 'builtin'
      const automaticFailure =
        status === 'failed' &&
        !(verification && errorCode === 'COMMAND_EXIT_NONZERO') &&
        (commandAudit || errorCode === 'EXECUTION_TIMEOUT')
      if (
        operation === 'command.run' &&
        (blocked || approved || automaticFailure) &&
        this.channels &&
        commandRecipients.length
      ) {
        const channels = this.channels
        const parsed = blocked ? ToolInputs['command.run'].safeParse(payload) : undefined
        const blockedText =
          parsed?.success && 'executable' in parsed.data
            ? formatApprovalCommand(parsed.data.executable, parsed.data.args)
            : undefined
        const notice = {
          requestId: operationId,
          deviceName: commandDeviceName,
          workspaceName: commandWorkspaceName,
          commandText: commandExecution?.commandText ?? blockedText,
          safetyReason: commandExecution?.safetyReason,
          status: blocked ? ('blocked' as const) : status,
          errorCode,
          exitCode: commandExitCode,
          durationMs: commandExecution?.durationMs,
          mode:
            commandExecution?.mode ??
            (commandRoute?.closedStatus === 'approved' ? ('approved' as const) : undefined),
        }
        commandRecipients.forEach((recipient, index) => {
          // 原审批卡先失效，再更新为执行结果；没有可更新的卡片则独立通知。
          const settled =
            commandRoute?.closedStatus === 'approved'
              ? commandRoute.settlements?.[index]
              : undefined
          void Promise.resolve(settled)
            .then((ref) => channels.notifyCommandResult(recipient, notice, ref))
            .catch(() => {
              this.logger.warn({
                event: 'command.notification_failed',
                requestId: operationId,
                channel: recipient.channel,
              })
            })
        })
      }
      // Git 只发送结果摘要，提交正文从本次已校验的参数读取，不进入持久化日志。
      const gitApproved = gitRoute?.closedStatus === 'approved'
      const gitOutcome = operationOutcome(status, errorCode)
      if (
        isGitOperation &&
        this.channels &&
        (gitApproved ||
          gitOutcome === 'blocked' ||
          operation === 'git.commit' ||
          (operation === 'git.add' && status === 'failed'))
      ) {
        const channels = this.channels
        const input =
          operation === 'git.commit' ? ToolInputs['git.commit'].safeParse(payload) : undefined
        const files = operation === 'git.add' ? ToolInputs['git.add'].safeParse(payload) : undefined
        const notice = {
          requestId: operationId,
          deviceName: gitDeviceName,
          workspaceName: gitWorkspaceName,
          operation,
          status: gitOutcome,
          approved: gitApproved,
          durationMs: gitExecution?.durationMs,
          errorCode: errorCode === PARTIAL_RESULT_CODE ? undefined : errorCode,
          skippedFileCount: gitSkippedFileCount,
          message: input?.success ? input.data.message.trim() : undefined,
          fileCount: gitFileCount ?? (files?.success ? files.data.paths.length : undefined),
          receipt:
            operation === 'git.commit' && status === 'success' ? gitExecution?.receipt : undefined,
        }
        gitRecipients.forEach((recipient, index) => {
          const settled = gitApproved ? gitRoute?.settlements?.[index] : undefined
          void Promise.resolve(settled)
            .then((ref) => channels.notifyGitResult(recipient, notice, ref))
            .catch(() => {
              this.logger.warn({
                event: 'git.notification_failed',
                requestId: operationId,
                channel: recipient.channel,
              })
            })
        })
      }
      // 保留在响应前等待一次审计写入的既有行为。
      await recordDeviceOperation(this.store, {
        operationId,
        userId,
        deviceId,
        workspaceId,
        clientId,
        operation,
        status,
        durationMs: Date.now() - startedAt,
        errorCode,
        exitCode: commandExitCode,
        commandAudit,
      })
    }
  }
}
