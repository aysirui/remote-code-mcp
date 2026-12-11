import path from 'node:path'

import type { LocalCommand } from '../../../workspace/state'

import type { CommandRiskContext } from './types'

/** 统一 Windows 和 Unix 程序名称的规则匹配形式，不修改实际执行参数。 */
export function normalizeProgram(executable: string): string {
  return path.win32
    .basename(executable)
    .toLowerCase()
    .replace(/\.(?:exe|com|cmd|bat|ps1)$/, '')
}

/** 风险规则共享规范化上下文；执行器仍使用原始程序和参数。 */
export function normalizeCommand(command: LocalCommand, registered: boolean): CommandRiskContext {
  return {
    program: normalizeProgram(command.executable),
    executable: command.executable,
    args: command.args,
    lower: command.args.map((arg) => arg.toLowerCase()),
    registered,
  }
}

/** 读取程序前置选项及首个操作数，跳过已知选项值，保留脚本或子命令的参数边界。 */
export function commandPrefix(args: string[], valueOptions: ReadonlySet<string>) {
  const options: string[] = []
  let index = 0
  for (; index < args.length; index++) {
    const arg = args[index]
    if (arg === '--') {
      index++
      break
    }
    if (arg === '-' || !arg.startsWith('-')) break
    options.push(arg)
    if (valueOptions.has(arg) && index + 1 < args.length) index++
  }
  return { options, operands: args.slice(index) }
}
