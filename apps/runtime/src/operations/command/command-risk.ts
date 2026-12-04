import path from 'node:path'

import type { LocalCommand } from '../../workspace/state'

export type CommandRisk = 'normal' | 'deny'

/** 读取程序前置选项及首个操作数，跳过已知选项值，保留脚本或子命令的参数边界。 */
function commandPrefix(args: string[], valueOptions: ReadonlySet<string>) {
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

const packageManagerOptions = new Set([
  '--filter',
  '--filter-prod',
  '-F',
  '--dir',
  '-C',
  '--cwd',
  '--prefix',
  '--workspace',
  '--userconfig',
  '--globalconfig',
  '--registry',
  '--config',
  '--config-file',
])
const npmOptions = new Set([...packageManagerOptions, '-w'])
const nodeOptions = new Set([
  '--conditions',
  '-C',
  '--input-type',
  '--test-name-pattern',
  '--test-skip-pattern',
  '--test-reporter',
  '--test-reporter-destination',
  '--env-file',
  '--env-file-if-exists',
])
const pythonOptions = new Set(['-W', '-X', '--check-hash-based-pycs'])
const denoOptions = new Set(['--config', '-c', '--import-map', '--lock'])
const scriptOptions = new Set(['-I', '-d', '--include'])
const systemctlOptions = new Set([
  '-H',
  '--host',
  '-M',
  '--machine',
  '--root',
  '--type',
  '--state',
  '--property',
])
const serviceMutations = new Set([
  'start',
  'stop',
  'restart',
  'reload',
  'force-reload',
  'try-restart',
  'reload-or-restart',
  'enable',
  'disable',
  'mask',
  'unmask',
  'kill',
  'edit',
  'daemon-reload',
  'set-property',
  'poweroff',
  'reboot',
  'halt',
  'suspend',
  'hibernate',
  'switch-root',
])

/** 按实际子命令判断外部执行、发布及配置写入。项目脚本名称和脚本参数按原样处理。 */
function blockedPackageCommand(program: string, args: string[]): boolean {
  const valueOptions = program === 'npm' ? npmOptions : packageManagerOptions
  const { operands } = commandPrefix(args, valueOptions)
  const [command] = operands
  if (command === 'config') {
    const [action] = commandPrefix(operands.slice(1), valueOptions).operands
    return ['set', 'delete', 'unset', 'edit', 'rm'].includes(action)
  }
  return ['publish', 'unpublish', 'deprecate', 'exec', 'dlx', 'x'].includes(command)
}

/** 识别解释器自身的动态执行选项；脚本后的参数由脚本解释。 */
function blockedInterpreterCommand(program: string, args: string[]): boolean {
  if (program === 'node' || program === 'bun') {
    const { options, operands } = commandPrefix(args, nodeOptions)
    return (
      (program === 'bun' && operands[0] === 'eval') ||
      options.some((arg) =>
        /^(?:-[epr].*|--(?:eval|print|require|import|preload|loader|experimental-loader)(?:=.*)?)$/.test(
          arg,
        ),
      )
    )
  }
  if (/^python(?:3(?:\.\d+)*)?w?$/.test(program)) {
    return commandPrefix(args, pythonOptions).options.some((arg) =>
      /^-[bBdEiIOPqRsSuvx]*c/.test(arg),
    )
  }
  if (program === 'deno') return commandPrefix(args, denoOptions).operands[0] === 'eval'
  const { options } = commandPrefix(args, scriptOptions)
  return options.some((arg) => {
    if (program === 'ruby') return /^-[er]/.test(arg)
    if (program === 'perl') return /^-[eEMm]/.test(arg)
    if (program === 'php') return /^-[rBREF]/.test(arg)
    return program === 'lua' && /^-[el]/.test(arg)
  })
}

/** 拦截能够从程序和参数确认的危险调用。未匹配项继续遵循工作区命令策略。 */
export function evaluateCommandRisk(command: LocalCommand, registered: boolean): CommandRisk {
  const program = path.win32
    .basename(command.executable)
    .toLowerCase()
    .replace(/\.(?:exe|com)$/, '')
  const args = command.args
  const lower = args.map((arg) => arg.toLowerCase())

  // 禁止直接执行磁盘管理、关机、权限提升，以及绕过独立文件/Git 工具的删除和 Shell。
  // 文件删除必须通过 file.delete，由路径检查及真实条目数决定是否禁止。
  if (
    /^(?:mkfs(?:\..+)?|diskpart|format|fdisk|parted|shutdown|reboot|halt|poweroff|sudo|runas|dd|rm|rmdir|del|erase|remove-item|unlink|shred|git|sh|bash|zsh|fish|cmd|powershell|pwsh)$/.test(
      program,
    ) ||
    (program === 'find' && lower.includes('-delete'))
  )
    return 'deny'

  // 实际修改权限、启动外部执行器或改动服务时拒绝。版本、帮助与明确的只读查询按工作区策略执行。
  if (
    /^(?:chmod|chown|chgrp|takeown|kill|taskkill|mv|move|robocopy|rsync|xargs|env|busybox|wsl|ssh|nohup|timeout|nice|stdbuf)$/.test(
      program,
    )
  ) {
    const infoOnly =
      args.length === 1 &&
      (['--help', '--version'].includes(args[0]) ||
        (program === 'kill' && args[0] === '-l') ||
        (program === 'ssh' && args[0] === '-V'))
    if (!infoOnly) return 'deny'
  }
  if (
    program === 'icacls' &&
    lower.some((arg) =>
      /^\/(?:grant|deny|remove|reset|inheritance|setowner|restore|save|setintegritylevel)(?::.*)?$/.test(
        arg,
      ),
    )
  )
    return 'deny'
  if (
    program === 'reg' &&
    [
      'add',
      'delete',
      'copy',
      'import',
      'load',
      'unload',
      'restore',
      'replace',
      'save',
      'export',
    ].includes(lower[0])
  )
    return 'deny'
  if (
    program === 'sc' &&
    [
      'create',
      'delete',
      'config',
      'start',
      'stop',
      'pause',
      'continue',
      'failure',
      'failureflag',
      'sdset',
      'description',
      'privs',
    ].includes(lower[lower[0]?.startsWith('\\\\') ? 1 : 0])
  )
    return 'deny'
  if (
    program === 'systemctl' &&
    serviceMutations.has(commandPrefix(args, systemctlOptions).operands[0])
  )
    return 'deny'
  if (program === 'service' && serviceMutations.has(lower[1])) return 'deny'

  // find 动作会操作匹配的路径或启动外部程序。
  if (
    program === 'find' &&
    args.some((arg) => ['-exec', '-execdir', '-ok', '-okdir'].includes(arg))
  )
    return 'deny'

  // 远程临时调用只能指定程序名；本地可登记固定程序路径，仍须通过下列安全检查。
  if (!registered && /[\\/]/.test(command.executable)) return 'deny'
  if (/^(?:npx|bunx|eval|exec|mshta|rundll32|regsvr32|cscript|wscript)$/.test(program))
    return 'deny'
  if (/^(?:npm|pnpm|yarn|bun)$/.test(program) && blockedPackageCommand(program, args)) return 'deny'
  if (blockedInterpreterCommand(program, args)) return 'deny'
  // 执行器按参数数组启动程序；普通参数里的符号不具备 Shell 语义。
  return 'normal'
}
