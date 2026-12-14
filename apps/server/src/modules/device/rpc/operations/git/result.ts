import {
  gitRpcTimeoutMs,
  isGitOperation,
  operationOutcome,
  PARTIAL_RESULT_CODE,
  ToolInputs,
  ToolOutputs,
} from '@rcm/protocol'

import { DeviceRpcError } from '../../errors'
import type { RpcOperationHandler } from '../context'

export const gitResultHandler: RpcOperationHandler = {
  timeout(settings, operation) {
    return isGitOperation(operation) ? gitRpcTimeoutMs(operation, settings) : settings.rpcTimeoutMs
  },
  failure(context, error, authorized) {
    // Git 原始错误仅留本机；向发起调用者返回关联编号以定位 Runtime 日志。
    return authorized ? new DeviceRpcError(error.message, undefined, context.operationId) : error
  },
  result(context, result) {
    const { operation } = context
    const parsed = ToolOutputs[operation].safeParse(result)
    if (!parsed.success) throw new DeviceRpcError('INVALID_TOOL_RESULT')
    const data = parsed.data
    if (data && typeof data === 'object') {
      if ('complete' in data && !data.complete) context.errorCode = PARTIAL_RESULT_CODE
      if ('skippedFileCount' in data) {
        context.gitFileCount = data.fileCount
        context.gitSkippedFileCount = data.skippedFileCount
      } else if ('committed' in data) context.gitFileCount = data.committed.length
    }
    return data
  },
  completed(context, channels, logger) {
    const {
      operation,
      operationId,
      status,
      errorCode,
      gitExecution,
      gitFileCount,
      gitSkippedFileCount,
      recipients,
      deviceName,
      workspaceName,
      route,
      payload,
    } = context
    // Git 只发送结果摘要，提交正文从本次已校验的参数读取，不进入持久化日志。
    const gitApproved = route?.closedStatus === 'approved'
    const gitOutcome = operationOutcome(status, errorCode)
    if (gitApproved || gitOutcome === 'blocked') {
      const input =
        operation === 'git.commit' ? ToolInputs['git.commit'].safeParse(payload) : undefined
      const files = operation === 'git.add' ? ToolInputs['git.add'].safeParse(payload) : undefined
      const notice = {
        requestId: operationId,
        deviceName,
        workspaceName,
        operation,
        status: gitOutcome,
        approved: gitApproved,
        durationMs: gitExecution?.durationMs,
        remoteProgress: operation === 'git.pull' ? gitExecution?.remoteProgress : undefined,
        timeoutStep: gitExecution?.timeoutStep,
        errorCode: errorCode === PARTIAL_RESULT_CODE ? undefined : errorCode,
        safetyReason: gitExecution?.safetyReason,
        blockedOptions: gitExecution?.blockedOptions,
        skippedFileCount: gitSkippedFileCount,
        message: input?.success ? input.data.message.trim() : undefined,
        fileCount: gitFileCount ?? (files?.success ? files.data.paths.length : undefined),
        receipt:
          operation === 'git.commit' && status === 'success' ? gitExecution?.receipt : undefined,
      }
      recipients.forEach((recipient, index) => {
        const settled = gitApproved ? route?.settlements?.[index] : undefined
        void Promise.resolve(settled)
          .then((ref) => channels.notifyGitResult(recipient, notice, ref))
          .catch(() => {
            logger.warn({
              event: 'git.notification_failed',
              requestId: operationId,
              channel: recipient.channel,
            })
          })
      })
    }
  },
}
