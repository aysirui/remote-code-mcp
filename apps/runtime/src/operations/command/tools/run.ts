import path from 'node:path'

import {
  COMMAND_MAX_TIMEOUT_MS,
  type CommandAudit,
  type CommandExecutionInfo,
  type CommandRunInput,
  DEFAULT_SETTINGS,
  formatApprovalCommand,
  type RuntimeSettings,
  sanitizeCommandAudit,
  ToolInputs,
  ToolOutputs,
} from '@rcm/protocol'

import { logger, summarizeError } from '../../../logger'
import { resolveSafe } from '../../../workspace/filesystem/path-safety'
import { type LocalWorkspace, policyForOperation } from '../../../workspace/state'
import type { OperationHandler } from '../../operation'
import { commandDecision, commandFingerprint, commandRequiresApproval } from '../approval/policy'
import { builtinCommandTimeoutKey } from '../core/registry'
import { commandExecutionProvider } from '../execution/provider'
import { CommandResultError } from '../execution/result-error'

/** 未设置独立超时的登记项及临时命令默认执行 60 秒。 */
export const COMMAND_TIMEOUT_MS = DEFAULT_SETTINGS.commandTimeoutMs

/**
 * 以 Runtime 账号权限执行通过本地策略的命令，不提供 OS 隔离。
 *
 * @param w 已授权的本地工作区，命令工作目录为真实根目录或已核验的单个子项目目录
 * @param input 登记命令 ID 或临时程序及参数
 * @param approvalResourceHash 本机审批生成的命令指纹，不接受远程传入
 * @param timeoutMs 内部测试可覆盖超时；生产优先使用本机登记项的 timeoutMs
 * @param onExecution 执行前接收脱敏审计元数据，不包含命令输出
 * @param requestId 可选 RPC ID，仅用于关联本地命令日志
 * @param settings 当前工作区的有效执行配置
 * @param onExecutionInfo 接收执行方式和实际耗时
 * @param notifyResult 已配置通知渠道且经过审批时允许返回用于结算的完整命令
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
  const root = await resolveSafe(w, '.')
  const decision = commandDecision(w, input)
  const { command: selected, requiresApproval, source, target } = decision
  const cwd = target.cwd ?? root
  if (
    (requiresApproval || approvalResourceHash !== undefined) &&
    approvalResourceHash !== commandFingerprint(decision)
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
  // 只向命令传递必要的运行环境变量，避免继承 Runtime 的凭据及代理等敏感配置。
  const env: NodeJS.ProcessEnv = {
    [process.platform === 'win32' ? 'Path' : 'PATH']: [
      ...(target.binPaths ?? []),
      process.env.PATH ?? process.env.Path ?? '',
    ]
      .filter(Boolean)
      .join(path.delimiter),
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
      cwd,
      timeoutMs: effectiveTimeoutMs,
      resolvedExecutable: target.executable,
      resolvedArgs: target.args,
      risk: decision.risk,
      findings: decision.findings,
    },
  }
  const startedAt = Date.now()
  const mode =
    approvalResourceHash !== undefined ? 'approved' : source === 'temporary' ? 'automatic' : source
  logger.info('command.started', logContext)
  // 普通执行结果留给调用方，人工审批结果用于结算原审批卡片。
  const result = await commandExecutionProvider
    .run({
      executable: target.executable,
      args: target.args,
      cwd,
      env,
      timeoutMs: effectiveTimeoutMs,
      outputLimitBytes: settings.commandOutputLimitBytes,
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
        ...(notifyResult && mode === 'approved'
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

export const commandRunOperation = {
  async validate(_w, raw) {
    // 风险决策与执行分别核验工作区，这里只做参数前检。
    ToolInputs['command.run'].parse(raw)
  },
  async requiresApproval(w, raw) {
    if (policyForOperation(w, 'command.run') === 'deny') throw Error('POLICY_DENIED')
    await resolveSafe(w, '.')
    return commandRequiresApproval(w, raw)
  },
  approval(w, raw) {
    const decision = commandDecision(w, raw)
    const { command: selected, registered, risk } = decision
    const text = formatApprovalCommand(selected.executable, selected.args)
    const reason =
      risk.level === 'normal'
        ? '工作区策略要求人工确认'
        : (risk.level === 'high' ? '高风险' : '风险不确定') +
          '：' +
          risk.reason +
          '（' +
          risk.ruleId +
          '）'
    const cwd = decision.target.cwd ?? w.root
    const directoryLabel =
      cwd === w.root
        ? '工作区根目录'
        : '工作区内 ' + path.relative(w.root, cwd).split(path.sep).join('/')
    // 快捷审批仍是人工确认。仅短小、无歧义且位于根目录的命令可作为候选；
    // 系统通知再检查风险原因、完整性及用户开关，明确禁止的命令在 commandDecision 中已拒绝。
    const quickApprovalText =
      cwd === w.root && /^[A-Za-z0-9_./:@= -]{1,60}$/.test(text) ? text : undefined
    return {
      path: '',
      preview: '',
      fingerprint: commandFingerprint(decision),
      quickApprovalText,
      command: { text, cwd, directoryLabel, registered, reason },
      externalDetails: [
        '完整命令：' + text,
        '工作目录：' + directoryLabel,
        ...(!registered ? ['授权范围：仅本次，不会登记到命令列表。'] : []),
        '审批原因：' + reason,
      ].join('\n'),
    }
  },
  // Command RPC 已单独预留审批后的执行及结果回传预算。
  approvalWaitMs(_request, timeoutMs) {
    return timeoutMs
  },
  async execute(w, raw, settings, options) {
    const payload = ToolInputs['command.run'].parse(raw)
    const result = await runCheckedCommand(
      w,
      payload,
      options.expectedFingerprint,
      undefined,
      options.onCommandExecution,
      options.requestId,
      settings,
      options.onCommandExecutionInfo,
      options.notifyResult,
    )
    const commandResult = ToolOutputs['command.run'].safeParse(result)
    if (!commandResult.success) throw Error('INVALID_TOOL_RESULT')
    if (result.timedOut) throw new CommandResultError('COMMAND_TIMEOUT', commandResult.data)
    if (result.exitCode === null)
      throw new CommandResultError('COMMAND_PROCESS_TERMINATED', commandResult.data)
    if (result.exitCode !== 0)
      throw new CommandResultError('COMMAND_EXIT_NONZERO', commandResult.data)
    return commandResult.data
  },
} satisfies OperationHandler
