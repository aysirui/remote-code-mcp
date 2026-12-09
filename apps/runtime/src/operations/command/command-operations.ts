import {
  COMMAND_MAX_TIMEOUT_MS,
  type CommandAudit,
  type CommandExecutionInfo,
  type CommandResultErrorCode,
  type CommandRunInput,
  DEFAULT_SETTINGS,
  formatApprovalCommand,
  type RuntimeSettings,
  sanitizeCommandAudit,
  type ToolOutput,
} from '@rcm/protocol'

import { logger, summarizeError } from '../../logger'
import { resolveSafe } from '../../workspace/path-safety'
import { type LocalWorkspace, policyForOperation } from '../../workspace/state'

import { commandDecision, commandFingerprint } from './command-policy'
import { builtinCommandTimeoutKey } from './command-registry'
import { isProjectVerification } from './command-verification'
import { commandExecutionProvider } from './execution/provider'

/** 未设置独立超时的登记项及临时命令默认执行 60 秒。 */
export const COMMAND_TIMEOUT_MS = DEFAULT_SETTINGS.commandTimeoutMs

/** 已启动命令失败，保留限长结果以回复发起调用的客户端；Server 不持久化结果。 */
export class CommandResultError extends Error {
  /** @param code 稳定失败码。 @param result 已校验的、限长的命令结果。 */
  constructor(
    code: CommandResultErrorCode,
    readonly result: ToolOutput<'command.run'>,
  ) {
    super(code)
  }
}

/**
 * 以 Runtime 账号权限执行通过本地策略的命令，不提供 OS 隔离。
 *
 * @param w 已授权的本地工作区，命令工作目录固定为其真实根目录
 * @param input 登记命令 ID 或临时程序及参数
 * @param approvalResourceHash 本机审批生成的命令指纹，不接受远程传入
 * @param timeoutMs 内部测试可覆盖超时；生产优先使用本机登记项的 timeoutMs
 * @param onExecution 执行前接收脱敏审计元数据，不包含命令输出
 * @param requestId 可选 RPC ID，仅用于关联本地命令日志
 * @param settings 当前工作区的有效执行配置
 * @param onExecutionInfo 接收通知分类、执行方式和实际耗时
 * @param notifyResult 已配置通知渠道时允许返回用于投递的完整命令
 * @returns 退出码、限长输出及供 RPC 层区分失败原因的超时状态
 */
export async function runCheckedCommand(
  w: LocalWorkspace,
  input: CommandRunInput,
  approvalResourceHash?: string,
  timeoutMs?: number,
  onExecution?: (command: CommandAudit) => void,
  requestId?: string,
  settings: RuntimeSettings = DEFAULT_SETTINGS,
  onExecutionInfo?: (info: CommandExecutionInfo) => void,
  notifyResult = false,
) {
  if (!w.enabled) throw Error('PERMISSION_DENIED')
  if (policyForOperation(w, 'command.run') === 'deny') throw Error('POLICY_DENIED')
  const { command: selected, requiresApproval, source } = commandDecision(w, input)
  if (
    (requiresApproval || approvalResourceHash !== undefined) &&
    approvalResourceHash !== commandFingerprint(selected)
  )
    throw Error('COMMAND_APPROVAL_REQUIRED')
  // 内置命令使用 Console 配置，自定义登记命令仍优先尊重本机显式超时。
  const timeoutKey = source === 'builtin' ? builtinCommandTimeoutKey(selected.id) : undefined
  const configuredTimeout = timeoutKey
    ? settings[timeoutKey]
    : (selected.timeoutMs ?? settings.commandTimeoutMs)
  const effectiveTimeoutMs = timeoutMs ?? configuredTimeout
  if (
    !Number.isSafeInteger(effectiveTimeoutMs) ||
    effectiveTimeoutMs <= 0 ||
    effectiveTimeoutMs > COMMAND_MAX_TIMEOUT_MS
  )
    throw Error('INVALID_COMMAND_TIMEOUT')
  const root = await resolveSafe(w, '.')
  // 只向命令传递必要的运行环境变量，避免继承 Runtime 的凭据及代理等敏感配置。
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    Path: process.env.Path,
    SystemRoot: process.env.SystemRoot,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    CI: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_PAGER: 'cat',
  }
  onExecution?.(sanitizeCommandAudit(selected))
  // 本地日志保留实际执行信息；审计回调仍只接收独立的脱敏对象。
  const logContext = {
    requestId,
    command: {
      id: 'command' in input ? input.command : undefined,
      executable: selected.executable,
      args: selected.args,
      cwd: root,
      timeoutMs: effectiveTimeoutMs,
    },
  }
  const startedAt = Date.now()
  const mode =
    approvalResourceHash !== undefined ? 'approved' : source === 'temporary' ? 'automatic' : source
  const verification = isProjectVerification(selected)
  logger.info('command.started', logContext)
  // 启动失败、超时和异常终止均应提醒；常规验证的非零退出码留给调用方处理。
  let notifyAutomaticFailure = true
  const result = await commandExecutionProvider
    .run({
      executable: selected.executable,
      args: selected.args,
      cwd: root,
      env,
      timeoutMs: effectiveTimeoutMs,
      outputLimitBytes: settings.commandOutputLimitBytes,
    })
    .then((result) => {
      notifyAutomaticFailure =
        result.timedOut || result.exitCode === null || (!verification && result.exitCode !== 0)
      return result
    })
    .catch((cause: unknown) => {
      logger.error('command.start_failed', {
        ...logContext,
        code: 'COMMAND_START_FAILED',
        durationMs: Date.now() - startedAt,
        error: summarizeError(cause),
      })
      throw Error('COMMAND_START_FAILED', { cause })
    })
    .finally(() =>
      onExecutionInfo?.({
        mode,
        durationMs: Date.now() - startedAt,
        ...(verification ? { verification } : {}),
        ...(notifyResult && (mode === 'approved' || notifyAutomaticFailure)
          ? { commandText: formatApprovalCommand(selected.executable, selected.args) }
          : {}),
      }),
    )
  const details = { ...logContext, ...result, durationMs: Date.now() - startedAt }
  if (result.timedOut || result.exitCode !== 0) logger.error('command.failed', details)
  else logger.info('command.completed', details)
  return {
    command: 'command' in input ? input.command : selected.executable,
    exitCode: result.exitCode,
    output: result.output,
    truncated: result.truncated,
    timedOut: result.timedOut,
  }
}
