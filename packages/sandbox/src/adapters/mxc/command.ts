import fs from 'node:fs/promises'
import path from 'node:path'

import { SandboxError } from '../../errors'
import { absolutePath } from '../../policy'

/** POSIX shell 单引号编码，确保结构化参数不变为命令语法。 */
export function commandLine(
  executable: string,
  args: readonly string[],
  platform = process.platform,
): string {
  if (
    !executable ||
    [executable, ...args].some((part) => typeof part !== 'string' || part.includes('\0'))
  )
    throw new SandboxError('SANDBOX_INVALID_COMMAND', '无效的程序或参数')
  if (platform === 'win32') {
    const quoteWindows = (value: string) => {
      const slash = '\\'
      let result = '"'
      let count = 0
      for (const ch of value) {
        if (ch === slash) {
          count++
          continue
        }
        result += slash.repeat(ch === '"' ? count * 2 + 1 : count) + ch
        count = 0
      }
      return result + slash.repeat(count * 2) + '"'
    }
    // 仅在需要时引用参数；cmd 等原生程序需要未引用的 /d、/s、/c 开关。
    return [
      quoteWindows(executable),
      ...args.map((arg) => (arg && !/[\s"]/.test(arg) ? arg : quoteWindows(arg))),
    ].join(' ')
  }
  const quote = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'"
  return 'exec ' + [executable, ...args].map(quote).join(' ')
}

const defaultExtensions = '.COM;.EXE;.BAT;.CMD'
const supportedExtensions = new Set(['.exe', '.com', '.cmd', '.bat'])

/** PATHEXT 仅允许原生程序与批处理，不通过文件关联启动任意解释器。 */
export function windowsExtensions(value?: string): string[] {
  return [
    ...new Set(
      (value ?? defaultExtensions)
        .split(';')
        .map((ext) => ext.trim().toLowerCase())
        .filter((ext) => supportedExtensions.has(ext)),
    ),
  ]
}

/** 仅从授权路径查找入口，Windows 保留明确的批处理扩展名。 */
export async function resolveExecutable(
  program: string,
  searchPath: string | undefined,
  allowed: (value: string) => boolean,
  pathExt?: string,
  denied: (value: string) => boolean = () => false,
): Promise<string> {
  const windows = process.platform === 'win32'
  const candidates = path.isAbsolute(program)
    ? [program]
    : program.includes('/') || program.includes('\\')
      ? []
      : (searchPath ?? '')
          .split(path.delimiter)
          .filter((value) => path.isAbsolute(value))
          .map((value) => path.join(value, program))
  for (const candidate of candidates.flatMap((value) =>
    windows && !path.extname(value)
      ? windowsExtensions(pathExt).map((ext) => value + ext)
      : [value],
  )) {
    if (windows && !supportedExtensions.has(path.extname(candidate).toLowerCase())) continue
    try {
      const original = absolutePath(candidate)
      const real = await fs.realpath(original)
      if (denied(original) || !allowed(real) || !(await fs.stat(real)).isFile()) continue
      if (windows) {
        const extension = path.extname(real).toLowerCase()
        if (!supportedExtensions.has(extension)) continue
        // 使用规范化安装路径运行脚本；不得借路径别名改变入口类型或绕过显式禁止规则。
        if (isBatch(original) !== isBatch(real)) continue
      } else await fs.access(real, 1)
      return real
    } catch {
      /* 仅检查其他候选，不扩大授权。 */
    }
  }
  throw new SandboxError('SANDBOX_INVALID_COMMAND', '程序不存在、不可执行或不在授权路径内')
}

export function isBatch(value: string): boolean {
  return /\.(cmd|bat)$/i.test(value)
}

/** cmd.exe 与 CRT 解析规则不同。使用固定解释器、关闭 AutoRun 与延迟展开。
 * 批处理可能通过 %* 或 CALL 再解析参数；拒绝无法安全保留的 shell 元字符，
 * 不将任意用户输入拼接成 shell 语句。不支持的参数需使用真实可执行入口。
 */
export function batchCommandLine(
  interpreter: string,
  script: string,
  args: readonly string[],
): string {
  const unsafe = (value: string) =>
    /["%!^&|<>]/.test(value) || [...value].some((character) => character.charCodeAt(0) < 32)
  if (
    [interpreter, script, ...args].some(unsafe) ||
    args.some((value) => /[()]/.test(value) || (/[\s,;=]/.test(value) && value.endsWith('\\')))
  )
    throw new SandboxError(
      'SANDBOX_INVALID_COMMAND',
      'Windows 批处理参数包含无法安全转义的字符，请使用实际可执行程序入口',
    )
  const quote = (value: string) => '"' + value + '"'
  const parameters = args.map((value) => (!value || /[\s,;=]/.test(value) ? quote(value) : value))
  // /s /c 的外层引号由 cmd 去掉，内层引号保留脚本路径与参数边界。
  return quote(interpreter) + ' /d /v:off /s /c "' + [quote(script), ...parameters].join(' ') + '"'
}

export interface ResolvedCommand {
  executable: string
  args: readonly string[]
  command: string
  windowsVerbatimArguments?: true
}

/** 解释器由真实系统目录决定，不能由用户 COMSPEC 或 PATH 替换。 */
export async function resolveCommand(
  executable: string,
  args: readonly string[],
  environment: Record<string, string>,
  allowed: (value: string) => boolean,
  systemDirectory?: string,
  denied: (value: string) => boolean = () => false,
): Promise<ResolvedCommand> {
  const program = await resolveExecutable(
    executable,
    environment.PATH,
    allowed,
    environment.PATHEXT,
    denied,
  )
  if (process.platform !== 'win32' || !isBatch(program))
    return { executable: program, args, command: commandLine(program, args) }
  if (!systemDirectory)
    throw new SandboxError('SANDBOX_INVALID_COMMAND', 'Windows 批处理需要授权的系统解释器')
  const interpreter = await resolveExecutable(
    path.join(systemDirectory, 'cmd.exe'),
    undefined,
    allowed,
    undefined,
    denied,
  )
  const command = batchCommandLine(interpreter, program, args)
  // 原生 cmd 使用已经校验过的命令尾部，不交给 Node 再进行 CRT 参数转义。
  return {
    executable: interpreter,
    args: [command.slice(commandLine(interpreter, [], 'win32').length + 1)],
    command,
    windowsVerbatimArguments: true,
  }
}
