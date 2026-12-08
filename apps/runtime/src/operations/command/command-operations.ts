import { createHash } from 'node:crypto'
import path from 'node:path'

import {
  COMMAND_MAX_TIMEOUT_MS,
  type CommandAudit,
  type CommandExecutionInfo,
  type CommandResultErrorCode,
  type CommandRunInput,
  CommandRunInputSchema,
  DEFAULT_SETTINGS,
  formatApprovalCommand,
  type RuntimeSettings,
  sanitizeCommandAudit,
  type ToolOutput,
} from '@rcm/protocol'

import { logger, summarizeError } from '../../logger'
import { resolveSafe } from '../../workspace/path-safety'
import type { LocalCommand, LocalWorkspace } from '../../workspace/state'
import { policyForOperation } from '../../workspace/state'

import { commandExecutionProvider } from './command-provider'
import { evaluateCommandRisk } from './command-risk'

/** 内置任务共享名称及超时配置，不因包管理器不同而重复定义。 */
const builtinTasks = {
  typecheck: { name: '类型检查', timeoutKey: 'typecheckTimeoutMs' },
  test: { name: '运行测试', timeoutKey: 'testTimeoutMs' },
  build: { name: '项目构建', timeoutKey: 'buildTimeoutMs' },
  lint: { name: '代码检查', timeoutKey: 'lintTimeoutMs' },
  format: { name: '格式化代码', timeoutKey: 'formatTimeoutMs' },
  'lint:fix': { name: '修复代码规范', timeoutKey: 'lintTimeoutMs' },
  'format:check': { name: '格式检查', timeoutKey: 'formatTimeoutMs' },
  check: { name: '综合检查', timeoutKey: 'typecheckTimeoutMs' },
} as const

/** 只允许固定的包管理器及项目脚本组合；Git 操作仍由独立工具处理。 */
const packageManagers = ['pnpm', 'npm', 'yarn', 'bun'] as const
const builtins: Record<string, LocalCommand> = {}
const builtinTimeoutKeys: Record<string, keyof RuntimeSettings> = {}

/** 识别包管理器的项目验证脚本；工作区选项可以位于脚本名前。 */
function isPackageVerification(program: string, args: string[]): boolean {
  if (!packageManagers.some((manager) => manager === program)) return false

  let index = 0
  // 跳过包管理器的工作区选择选项，后续脚本参数不参与分类。
  while (index < args.length) {
    const arg = args[index]
    if (
      (program === 'pnpm' && ['-r', '--recursive', '-w', '--workspace-root'].includes(arg)) ||
      (program === 'npm' && ['--workspaces', '--include-workspace-root'].includes(arg))
    ) {
      index++
    } else if (
      (program === 'pnpm' && ['-F', '--filter', '--filter-prod'].includes(arg)) ||
      (program === 'npm' && ['-w', '--workspace'].includes(arg))
    ) {
      index += 2
    } else if (
      (program === 'pnpm' && /^--filter(?:-prod)?=.+$/.test(arg)) ||
      (program === 'npm' && /^--workspace=.+$/.test(arg))
    ) {
      index++
    } else {
      break
    }
  }
  if (program === 'yarn' && args[index] === 'workspace') index += 2
  const action = args[index]
  if (action === 'run' || (program === 'npm' && action === 'run-script'))
    return Object.hasOwn(builtinTasks, args[index + 1])
  if (program === 'npm' || program === 'bun') return action === 'test'
  return Object.hasOwn(builtinTasks, action)
}

/** 固定的程序及起始参数；程序只有验证用途时可匹配任意参数。 */
const verificationPrefixes = new Map<string, readonly (readonly string[])[]>([
  ['go', [['test'], ['vet'], ['build']]],
  ['pytest', [[]]],
  ['mypy', [[]]],
  ['ruff', [['check'], ['format']]],
  [
    'python',
    [
      ['-m', 'pytest'],
      ['-m', 'unittest'],
      ['-m', 'mypy'],
      ['-m', 'ruff', 'check'],
    ],
  ],
  [
    'uv',
    [
      ['run', 'pytest'],
      ['run', 'ruff', 'check'],
      ['run', 'mypy'],
    ],
  ],
])

/** Maven 和 Gradle 可在一次调用中执行多个目标，全部目标都需要属于验证流程。 */
const mavenVerificationGoals = new Set([
  'clean',
  'validate',
  'compile',
  'test-compile',
  'test',
  'integration-test',
  'package',
  'verify',
])
const gradleVerificationTasks = new Set([
  'clean',
  'classes',
  'testClasses',
  'test',
  'check',
  'assemble',
  'build',
])
const javaVerificationFlags = new Set([
  '-q',
  '--quiet',
  '-B',
  '--batch-mode',
  '-o',
  '--offline',
  '--no-daemon',
  '--stacktrace',
])

/** 优先使用本机登记的通知方式；内置预设只用于自动执行结果分类。 */
function isProjectVerification({ executable, args, failureNotification }: LocalCommand): boolean {
  if (failureNotification === 'quiet') return true
  if (failureNotification === 'notify') return false

  const binary = path.win32
    .basename(executable)
    .toLowerCase()
    .replace(/\.(?:exe|com)$/, '')
  const program = /^python3(?:\.\d+)*$/.test(binary) ? 'python' : binary
  if (['mvn', 'mvnw', 'gradle', 'gradlew'].includes(program)) {
    const maven = program === 'mvn' || program === 'mvnw'
    const allowedTasks = maven ? mavenVerificationGoals : gradleVerificationTasks
    const tasks = args
      .filter((arg) => !javaVerificationFlags.has(arg) && !/^-D[\w.-]+(?:=.*)?$/.test(arg))
      .map((arg) => (maven || !arg.startsWith(':') ? arg : arg.slice(arg.lastIndexOf(':') + 1)))
    return tasks.some((task) => task !== 'clean') && tasks.every((task) => allowedTasks.has(task))
  }
  const prefixes = verificationPrefixes.get(program)
  if (prefixes) return prefixes.some((prefix) => prefix.every((arg, index) => args[index] === arg))
  return isPackageVerification(program, args)
}

for (const [task, definition] of Object.entries(builtinTasks)) {
  for (const executable of packageManagers) {
    const id = `${executable}-${task.replace(':', '-')}`
    builtins[id] = {
      id,
      name: `${definition.name}（${executable}）`,
      executable,
      args: ['run', task],
      timeoutMs: DEFAULT_SETTINGS[definition.timeoutKey],
    }
    builtinTimeoutKeys[id] = definition.timeoutKey
  }
  // 无前缀 ID 保持原有 pnpm 执行语义；历史自定义同名命令优先。
  const id = task.replace(':', '-')
  builtins[id] = { ...builtins[`pnpm-${id}`], id, name: definition.name }
  builtinTimeoutKeys[id] = definition.timeoutKey
}

export { formatApprovalCommand } from '@rcm/protocol'

/** 自定义登记命令通过本地管理接口保存；仅加载历史登记项时允许与新增内置 ID 同名。远程临时命令不写入注册表。 */
export function validateLocalCommand(input: unknown, existing = false): LocalCommand {
  if (!input || typeof input !== 'object') throw Error('INVALID_COMMAND')
  const data = input as Record<string, unknown>
  const id = data.id,
    name = data.name,
    executable = data.executable,
    args = data.args,
    timeoutMs = data.timeoutMs,
    failureNotification = data.failureNotification
  if (
    failureNotification !== undefined &&
    failureNotification !== 'auto' &&
    failureNotification !== 'quiet' &&
    failureNotification !== 'notify'
  )
    throw Error('命令失败通知方式无效')
  if (
    typeof id !== 'string' ||
    !/^[a-z][a-z0-9_-]{1,39}$/.test(id) ||
    (!existing && Object.hasOwn(builtins, id)) ||
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 80 ||
    typeof executable !== 'string' ||
    !executable.trim() ||
    executable.length > 260 ||
    /[\r\n\0]/.test(executable) ||
    (timeoutMs !== undefined &&
      (!Number.isSafeInteger(timeoutMs) ||
        (timeoutMs as number) < 1000 ||
        (timeoutMs as number) > COMMAND_MAX_TIMEOUT_MS)) ||
    !Array.isArray(args) ||
    args.length > 20 ||
    !args.every((arg) => typeof arg === 'string' && arg.length <= 500 && !/[\r\n\0]/.test(arg))
  )
    throw Error('INVALID_COMMAND')
  // 禁止直接调用 Shell 和 Git；禁止 Windows 可能重新解释的尾部字符。
  const base = path.win32.basename(executable.trim()).toLowerCase()
  if (!base || /[.\s:]$/.test(base)) throw Error('INVALID_COMMAND')
  if (
    /\.(?:bat|cmd|ps1|sh)$/i.test(base) ||
    /^(?:sh|bash|zsh|fish|cmd(?:\.exe)?|powershell(?:\.exe)?|pwsh(?:\.exe)?|git(?:\.exe|\.cmd)?)$/.test(
      base,
    )
  )
    throw Error('SHELL_EXECUTABLE_DENIED')
  return {
    id,
    name: name.trim(),
    executable: executable.trim(),
    args: [...args],
    ...(timeoutMs === undefined ? {} : { timeoutMs: timeoutMs as number }),
    ...(failureNotification === undefined ? {} : { failureNotification }),
  }
}

/** 只向 AI 提供命令元数据，不返回本地工作区根路径或私有凭据。 */
export function listCommands(w: LocalWorkspace): LocalCommand[] {
  const custom = (w.commands || []).map((command) => validateLocalCommand(command, true))
  const customIds = new Set(custom.map((command) => command.id))
  return [...Object.values(builtins).filter((command) => !customIds.has(command.id)), ...custom]
}

/** 根据命令 ID 查找本机登记项；未知 ID 必须改用临时命令形式提供完整程序和参数。 */
export function resolveCommand(w: LocalWorkspace, id: string): LocalCommand {
  const command = listCommands(w).find((item) => item.id === id)
  if (!command) throw Error('COMMAND_NOT_ALLOWED')
  return command
}

/** 命令来源只由 Runtime 本地登记表确定，远程调用不能自行声明信任。 */
type CommandSource = 'builtin' | 'custom' | 'temporary'

export function resolveCommandRequest(
  w: LocalWorkspace,
  input: unknown,
): {
  command: LocalCommand
  registered: boolean
  source: CommandSource
} {
  const payload = CommandRunInputSchema.parse(input)
  const sourceFor = (id: string): CommandSource =>
    Object.hasOwn(builtins, id) && !w.commands?.some((item) => item.id === id)
      ? 'builtin'
      : 'custom'
  if ('command' in payload) {
    const command = resolveCommand(w, payload.command)
    return { command, registered: true, source: sourceFor(command.id) }
  }
  const command = validateLocalCommand({
    id: 'one-time',
    name: '未登记命令（仅本次）',
    executable: payload.executable,
    args: payload.args,
  })
  // 精确匹配整个参数数组，不能以命令前缀获得信任。
  const match = listCommands(w).find(
    (item) =>
      item.executable === command.executable &&
      JSON.stringify(item.args) === JSON.stringify(command.args),
  )
  if (match) return { command: match, registered: true, source: sourceFor(match.id) }
  // pnpm/Yarn 支持直接执行项目脚本；npm 仅 test 为这里的等价快捷方式。
  // Bun 的 test 是独立测试运行器，不把其快捷形式认作项目脚本。
  if (
    command.args.length === 1 &&
    (['pnpm', 'yarn'].includes(command.executable) ||
      (command.executable === 'npm' && command.args[0] === 'test'))
  ) {
    const alias = listCommands(w).find(
      (item) =>
        item.executable === command.executable &&
        sourceFor(item.id) === 'builtin' &&
        JSON.stringify(item.args) === JSON.stringify(['run', command.args[0]]),
    )
    if (alias)
      return { command: { ...alias, args: command.args }, registered: true, source: 'builtin' }
  }
  return { command, registered: false, source: 'temporary' }
}

/** 安全拦截附带临时命令文本供通知使用。错误正文只包含公开错误码。 */
export class CommandSafetyError extends Error {
  constructor(readonly commandText: string) {
    super('COMMAND_SAFETY_DENIED')
  }
}

/** 安全规则优先于工作区策略；审批与执行复用同一决策入口。 */
export function commandDecision(w: LocalWorkspace, input: unknown) {
  const policy = policyForOperation(w, 'command.run')
  if (policy === 'deny') throw Error('POLICY_DENIED')
  const resolved = resolveCommandRequest(w, input)
  const trusted = resolved.source !== 'temporary'
  const risk = evaluateCommandRisk(resolved.command, trusted)
  if (risk !== 'normal')
    throw new CommandSafetyError(
      formatApprovalCommand(resolved.command.executable, resolved.command.args),
    )
  return {
    ...resolved,
    risk,
    requiresApproval: policy === 'approval',
  }
}

export function commandRequiresApproval(w: LocalWorkspace, input: unknown): boolean {
  return commandDecision(w, input).requiresApproval
}

/** 等待审批期间禁止替换实际命令；通知偏好不参与审批资源核验。 */
export function commandFingerprint(command: LocalCommand): string {
  const { failureNotification: _notification, ...definition } = command
  return createHash('sha256').update(JSON.stringify(definition)).digest('hex')
}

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
  const timeoutKey = source === 'builtin' ? builtinTimeoutKeys[selected.id] : undefined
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
