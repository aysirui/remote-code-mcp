import { ZodError } from 'zod'

import {
  ApprovalAnswerSchema,
  type ApprovalEvent,
  type CommandAudit,
  type CommandExecutionInfo,
  type GitCommitReceipt,
  type GitRemoteProgress,
  isGitOperation,
  operationPolicyKeys,
  rpcErrorCategory,
  rpcPublicErrorCode,
  RpcRequestSchema,
} from '@rcm/protocol'
import { SandboxError } from '@rcm/sandbox'

import { LocalEvents } from '../local/local-events'
import { logger, summarizeError, summarizeRpcResult } from '../logger'
import { operationDescription } from '../notifications/notification-content'
import type { NotificationService } from '../notifications/notification-service'
import { CommandSafetyError } from '../operations/command/approval/policy'
import { CommandResultError } from '../operations/command/execution/result-error'
import { assertRequestAccess, execute, validateOperationSafety } from '../operations/executors'
import { GitSafetyError } from '../operations/git/core/config-policy'
import { GitTimeoutError } from '../operations/git/core/timeout'
import { GitRemoteError } from '../operations/git/tools/remote/remote-error'
import { type Config, type ServerProfile, serverWorkspaces } from '../workspace/state'

import { requiresApproval } from './approval-policy'
import { verifyApprovalResource } from './approval-verification'
import { handleWorkspaceRevocations } from './workspace-revocations'
import { WriteApprovalQueue } from './write-approvals'

/** RPC 业务处理与 WebSocket 生命周期分离；依赖均由连接层提供。 */
export interface RequestContext {
  config: Config
  server: ServerProfile
  approvals: WriteApprovalQueue
  events: LocalEvents
  notifications?: NotificationService
  isConnected: () => boolean
  /** 设备连接关闭时取消正在进行的文件流。 */
  connectionSignal?: AbortSignal
  /** 将临时审批通知发送到提交当前请求的设备连接。 */
  sendApproval?: (event: ApprovalEvent) => void
}

/** 只处理业务消息，返回 RPC 响应；连接层负责发送。 */
export async function handleGatewayMessage(
  raw: string,
  context: RequestContext,
): Promise<Record<string, unknown> | undefined> {
  const message: unknown = JSON.parse(raw)
  const decision = ApprovalAnswerSchema.safeParse(message)
  if (decision.success) {
    const { requestId, approvalId, approved } = decision.data
    logger.info('approval.answer_received', { requestId, approvalId, approved, source: 'remote' })
    if (context.isConnected()) context.approvals.answerRemote(requestId, approvalId, approved)
    else
      logger.warn('approval.answer_ignored', { requestId, approvalId, code: 'CONNECTION_REPLACED' })
    return
  }
  if (
    message &&
    typeof message === 'object' &&
    'kind' in message &&
    message.kind === 'workspace-revocations'
  ) {
    await handleWorkspaceRevocations(message as Record<string, unknown>, context)
    return
  }

  const req = RpcRequestSchema.parse(message)
  const startedAt = Date.now()
  // 请求上下文只传给本地日志；Pino 统一保护正文和凭据。
  const logContext = {
    requestId: req.id,
    workspaceId: req.workspaceId,
    operation: req.operation,
    workspaceName: undefined as string | undefined,
    workspaceRoot: undefined as string | undefined,
    policies: undefined as unknown,
    approvalRequired: undefined as boolean | undefined,
  }
  const usesFileContent = ['file.read', 'file.write', 'file.copy'].includes(req.operation)
  const logPayload = req.payload
  const isFileOperation = req.operation.startsWith('file.')
  const fallback = isFileOperation
    ? 'FILE_OPERATION_FAILED'
    : isGitOperation(req.operation)
      ? 'GIT_OPERATION_FAILED'
      : 'COMMAND_CONFIGURATION_FAILED'
  let stage: 'authorization' | 'validation' | 'approval' | 'execution' = 'authorization'
  let approved = false
  let workspaceName = ''
  let commandAudit: CommandAudit | undefined
  let commandExecution: CommandExecutionInfo | undefined
  let gitCommitReceipt: GitCommitReceipt | undefined
  let gitStartedAt: number | undefined
  let gitRemoteProgress: GitRemoteProgress | undefined
  let gitTimeoutStep: string | undefined
  /** 仅向配置通知渠道的 Server 返回 Git 执行耗时及提交回执。 */
  const gitExecution = () =>
    gitStartedAt === undefined
      ? undefined
      : {
          durationMs: Math.max(0, Date.now() - gitStartedAt),
          receipt: gitCommitReceipt,
          remoteProgress: gitRemoteProgress,
          timeoutStep: gitTimeoutStep,
        }
  logger.debug('rpc.received', { ...logContext, payload: logPayload })
  try {
    const workspace = serverWorkspaces(context.config, context.server).find(
      (item) => item.id === req.workspaceId,
    )
    if (!workspace) throw Error('WORKSPACE_NOT_FOUND')
    workspaceName = workspace.name
    logContext.workspaceName = workspace.name
    logContext.workspaceRoot = workspace.root
    logContext.policies = workspace.policies
    assertRequestAccess(workspace, req)
    logger.debug('rpc.authorized', { ...logContext, stage })

    // 执行器负责操作参数与路径安全；审批策略只决定是否需要本机确认。
    stage = 'validation'
    let approvalResourceHash: string | undefined
    const categories = operationPolicyKeys(req.operation)
    const policiesChanged = (current: typeof workspace) =>
      categories.some((key) => current.policies[key] !== workspace.policies[key]) ||
      (req.operation === 'command.run' &&
        JSON.stringify(current.sandboxPolicy) !== JSON.stringify(workspace.sandboxPolicy))
    logContext.approvalRequired = await requiresApproval(workspace, req)
    if (logContext.approvalRequired) {
      // 自动请求由执行入口校验；只有需要展示审批时才提前执行安全检查。
      await validateOperationSafety(workspace, req)
      stage = 'approval'
      logger.debug('rpc.approval.waiting', { ...logContext, stage })
      const decision = await context.approvals.request(req, workspace, context.sendApproval)
      if (decision.errorCode) throw Error(decision.errorCode)
      approved = true
      approvalResourceHash = decision.resourceHash
      logger.debug('rpc.approval.granted', { ...logContext, stage })
    }

    // 用户等待审批期间可能撤销授权；以最新工作区授权作为执行依据。
    stage = 'authorization'
    if (!context.isConnected()) throw Error('CONNECTION_REPLACED')
    const currentWorkspace = serverWorkspaces(context.config, context.server).find(
      (item) => item.id === req.workspaceId,
    )
    if (!currentWorkspace) throw Error('WORKSPACE_PERMISSION_REVOKED')
    // 审批期间可能变更权限或策略，实际执行前必须重新校验最新授权。
    assertRequestAccess(currentWorkspace, req)
    if (currentWorkspace.root !== workspace.root || policiesChanged(currentWorkspace))
      throw Error('WORKSPACE_PERMISSION_REVOKED')
    if (approvalResourceHash)
      await verifyApprovalResource(currentWorkspace, req, approvalResourceHash)
    stage = 'execution'
    if (req.notifyApproval && isGitOperation(req.operation)) gitStartedAt = Date.now()
    logger.debug('rpc.execution.started', { ...logContext, stage })
    // 上传或本机复制发布前再次检查授权与目录绑定，防止写入已撤销的工作区。
    const fileTransfer = usesFileContent
      ? {
          gateway: context.server.gateway,
          signal: AbortSignal.any([
            AbortSignal.timeout(Math.max(1, req.deadlineAt - Date.now())),
            ...(context.connectionSignal ? [context.connectionSignal] : []),
          ]),
          assertActive: () => {
            if (!context.isConnected()) throw Error('CONNECTION_REPLACED')
            const latest = serverWorkspaces(context.config, context.server).find(
              (item) => item.id === req.workspaceId,
            )
            if (!latest || latest.root !== currentWorkspace.root || policiesChanged(latest))
              throw Error('WORKSPACE_PERMISSION_REVOKED')
            assertRequestAccess(latest, req)
          },
        }
      : undefined
    const data = await execute(currentWorkspace, req, {
      commandSignal: AbortSignal.any([
        AbortSignal.timeout(Math.max(1, req.deadlineAt - Date.now())),
        ...(context.connectionSignal ? [context.connectionSignal] : []),
      ]),
      expectedFingerprint: approvalResourceHash,
      onCommandExecution: (command) => {
        commandAudit = command
      },
      fileTransfer: fileTransfer,
      onCommandExecutionInfo: (info) => {
        commandExecution = info
      },
      onGitRemoteProgress: (progress) => {
        gitRemoteProgress = progress
        logger.debug('git.remote.progress', { ...logContext, gitRemoteProgress: progress })
      },
      onGitCommitReceipt: (receipt) => {
        gitCommitReceipt = receipt
      },
    })
    if (approved)
      context.notifications?.emit(
        'approvalResult',
        'RCM · 审批操作已完成',
        workspaceName + ' · ' + operationDescription(req.operation),
        req.id,
        undefined,
        req.operation === 'command.run' ? 'short' : undefined,
      )
    logger.info('rpc.completed', {
      ...logContext,
      stage,
      payload: logPayload,
      approved,
      durationMs: Date.now() - startedAt,
      result: req.operation === 'command.run' ? undefined : summarizeRpcResult(data),
    })
    return {
      kind: 'response',
      id: req.id,
      success: true,
      data,
      commandAudit,
      commandExecution,
      gitExecution: gitExecution(),
    }
  } catch (error: unknown) {
    // 文件路径可能在校验、审批或读写时消失。统一返回缺失状态，绝对路径和系统异常留在本机日志。
    let code: string
    if (error instanceof SandboxError) {
      code = error.code
    } else if (error instanceof ZodError) {
      code = 'INVALID_TOOL_ARGUMENTS'
    } else if (
      isFileOperation &&
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'ENOENT'
    ) {
      code = 'FILE_NOT_FOUND'
    } else {
      code = rpcPublicErrorCode(error instanceof Error ? error.message : undefined, fallback)
    }
    const result = error instanceof CommandResultError ? error.result : undefined
    if (req.notifyApproval && error instanceof CommandSafetyError) {
      commandExecution = {
        mode: 'automatic',
        durationMs: 0,
        commandText: error.commandText,
        safetyReason: `${error.risk.reason}（${error.risk.ruleId}）`,
      }
    }
    const gitSafety = error instanceof GitSafetyError ? error : undefined
    if (error instanceof GitTimeoutError) gitTimeoutStep = error.step
    const safetyReason =
      gitSafety?.reason ??
      (error instanceof CommandSafetyError
        ? error.risk.reason + '（' + error.risk.ruleId + '）'
        : code === 'SHELL_EXECUTABLE_DENIED'
          ? '通用命令不支持直接启动 Shell 或脚本解释入口'
          : undefined)
    if (rpcErrorCategory(code) === 'security')
      context.notifications?.emit(
        'securityBlocked',
        'RCM · 安全规则拦截',
        [
          workspaceName + ' · ' + operationDescription(req.operation),
          '错误：' + code,
          gitSafety?.options.length ? '拦截项：' + gitSafety.options.join('、') : undefined,
          safetyReason,
        ]
          .filter(Boolean)
          .join('\n'),
        req.id,
      )
    else if (approved)
      context.notifications?.emit(
        'approvalResult',
        'RCM · 审批操作执行失败',
        [
          workspaceName + ' · ' + operationDescription(req.operation),
          gitRemoteProgress === 'fetched' || gitRemoteProgress === 'merging'
            ? '远程获取已完成，本地合并未确认完成'
            : undefined,
          gitTimeoutStep ? '超时步骤：' + gitTimeoutStep : undefined,
          '错误：' + code,
        ]
          .filter(Boolean)
          .join('\n'),
        req.id,
      )
    else if (stage === 'execution' && req.operation === 'command.run')
      context.notifications?.emit('commandFailed', 'RCM · 命令执行失败', workspaceName, req.id)
    logger.error('rpc.failed', {
      ...logContext,
      payload: logPayload,
      stage: error instanceof ZodError ? 'validation' : stage,
      code,
      durationMs: Date.now() - startedAt,
      exitCode: result?.exitCode,
      gitRemoteProgress,
      gitTimeoutStep,
      truncated: result?.truncated,
      approved,
      safetyReason,
      blockedOptions: gitSafety?.options,
      ...(error instanceof CommandSafetyError ? { risk: error.risk } : {}),
      ...(error instanceof GitRemoteError ? { output: error.diagnostic } : {}),
      error: summarizeError(error),
      // 非预期的底层异常保留原始堆栈；稳定业务拒绝只记录诊断摘要。
      err:
        code === fallback && error instanceof Error && error.message !== code ? error : undefined,
    })
    return {
      kind: 'response',
      id: req.id,
      success: false,
      ...(result ? { data: result } : {}),
      commandAudit,
      commandExecution,
      gitExecution:
        req.notifyApproval && gitSafety
          ? {
              ...gitExecution(),
              durationMs: gitExecution()?.durationMs ?? 0,
              safetyReason: gitSafety.reason,
              blockedOptions: gitSafety.options,
            }
          : gitExecution(),
      error: {
        code,
        message: code,
      },
    }
  }
}
