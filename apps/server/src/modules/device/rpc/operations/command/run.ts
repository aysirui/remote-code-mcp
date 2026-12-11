import {
  COMMAND_MAX_TIMEOUT_MS,
  formatApprovalCommand,
  ToolInputs,
  ToolOutputs,
} from '@rcm/protocol'

import { DeviceRpcError } from '../../errors'
import type { RpcOperationHandler } from '../context'

export const commandRunHandler: RpcOperationHandler = {
  timeout: (settings) => settings.approvalTimeoutMs + COMMAND_MAX_TIMEOUT_MS + 15_000,
  result(context, result) {
    const parsed = ToolOutputs['command.run'].safeParse(result)
    if (!parsed.success) throw new DeviceRpcError('INVALID_TOOL_RESULT')
    context.commandExitCode = parsed.data.exitCode
    return { ...parsed.data, requestId: context.operationId }
  },
  failure(context, error, authorized) {
    context.commandExitCode = error.commandResult?.exitCode
    return authorized
      ? new DeviceRpcError(error.message, error.commandResult, context.operationId)
      : error
  },
  completed(context, channels, logger) {
    const {
      operationId,
      status,
      errorCode,
      commandExecution,
      commandExitCode,
      recipients,
      deviceName,
      workspaceName,
      route,
      payload,
    } = context
    // 普通命令结果只返回调用方并记录审计；安全拦截和人工审批结算独立于任务报告。
    const blocked = errorCode === 'COMMAND_SAFETY_DENIED' || errorCode === 'SHELL_EXECUTABLE_DENIED'
    const approved = commandExecution?.mode === 'approved' || route?.closedStatus === 'approved'
    if ((blocked || approved) && recipients.length) {
      const parsed = blocked ? ToolInputs['command.run'].safeParse(payload) : undefined
      const blockedText =
        parsed?.success && 'executable' in parsed.data
          ? formatApprovalCommand(parsed.data.executable, parsed.data.args)
          : undefined
      const notice = {
        requestId: operationId,
        deviceName,
        workspaceName,
        commandText: commandExecution?.commandText ?? blockedText,
        safetyReason:
          commandExecution?.safetyReason ??
          (errorCode === 'SHELL_EXECUTABLE_DENIED'
            ? '通用命令不支持直接启动 Shell 或脚本解释入口'
            : undefined),
        status: blocked ? ('blocked' as const) : status,
        errorCode,
        exitCode: commandExitCode,
        durationMs: commandExecution?.durationMs,
        mode:
          commandExecution?.mode ??
          (route?.closedStatus === 'approved' ? ('approved' as const) : undefined),
      }
      recipients.forEach((recipient, index) => {
        // 原审批卡先失效，再更新为执行结果；没有可更新的卡片则独立通知。
        const settled = route?.closedStatus === 'approved' ? route.settlements?.[index] : undefined
        void Promise.resolve(settled)
          .then((ref) => channels.notifyCommandResult(recipient, notice, ref))
          .catch(() => {
            logger.warn({
              event: 'command.notification_failed',
              requestId: operationId,
              channel: recipient.channel,
            })
          })
      })
    }
  },
}
