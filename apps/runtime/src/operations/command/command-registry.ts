import path from 'node:path'

import {
  COMMAND_MAX_TIMEOUT_MS,
  CommandRunInputSchema,
  DEFAULT_SETTINGS,
  type RuntimeSettings,
} from '@rcm/protocol'

import type { LocalCommand, LocalWorkspace } from '../../workspace/state'

/** 内置任务共享名称及超时配置，不因包管理器不同而重复定义。 */
export const builtinTasks = {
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
export const packageManagers = ['pnpm', 'npm', 'yarn', 'bun'] as const
const builtins: Record<string, LocalCommand> = {}
const builtinTimeoutKeys: Record<string, keyof RuntimeSettings> = {}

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

/** 内置命令对应的 Console 超时配置键；非内置命令不使用该映射。 */
export function builtinCommandTimeoutKey(id: string): keyof RuntimeSettings | undefined {
  return builtinTimeoutKeys[id]
}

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

/** 校验请求并确定实际执行定义及来源；临时命令不会登记。 */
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
