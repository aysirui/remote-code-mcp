import { commandPrefix } from '../normalize'
import { type CommandRiskRule, normal, risk } from '../types'

import { explicitChild } from './package-manager'

/** systemctl 的已知带值前置选项，用于定位实际服务操作。 */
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
/** 可能改变服务状态或配置的操作；系统电源类动作另有硬性禁止规则。 */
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

/** 系统服务、磁盘、进程、Shell 及外部执行器风险规则。 */
export const evaluateSystemRisk: CommandRiskRule = (context) => {
  const { program, args, lower } = context
  if (
    /^(?:mkfs(?:\..+)?|diskpart|format|fdisk|parted|shutdown|reboot|halt|poweroff|sudo|runas|dd)$/.test(
      program,
    )
  ) {
    if (args.length === 1 && ['--help', '--version'].includes(args[0])) return normal
    return risk(
      'critical',
      'SYSTEM_DESTRUCTION_OR_ELEVATION',
      '禁止磁盘管理、系统关机或权限提升操作',
    )
  }
  if (/^(?:sh|bash|zsh|fish|cmd|powershell|pwsh)$/.test(program))
    return risk(
      'critical',
      'SHELL_EXECUTABLE_DENIED',
      '当前执行接口不支持直接 Shell，保留参数数组执行边界',
    )

  // 透明包装器能够识别明确子命令时，由子命令的规则决定，不重复提升风险。
  if (['env', 'busybox', 'nohup'].includes(program) && explicitChild(context)) return

  if (/^(?:kill|taskkill|xargs|env|busybox|wsl|ssh|nohup|timeout|nice|stdbuf)$/.test(program)) {
    const infoOnly =
      args.length === 1 &&
      (['--help', '--version'].includes(args[0]) ||
        (program === 'kill' && args[0] === '-l') ||
        (program === 'ssh' && args[0] === '-V'))
    if (infoOnly) return normal
    return risk(
      'high',
      'SYSTEM_OR_WRAPPER_ACTION',
      '可能修改权限、进程、文件或启动其他程序，须人工确认',
    )
  }

  if (program === 'reg' || program === 'sc') {
    const action = lower[program === 'sc' && lower[0]?.startsWith('\\\\') ? 1 : 0]
    const mutations =
      program === 'reg'
        ? [
            'add',
            'delete',
            'copy',
            'restore',
            'load',
            'unload',
            'import',
            'export',
            'save',
            'flags',
          ]
        : [
            'create',
            'delete',
            'config',
            'description',
            'failure',
            'failureflag',
            'start',
            'stop',
            'pause',
            'continue',
            'sdset',
            'privs',
            'sidtype',
            'triggerinfo',
            'interrogate',
            'control',
          ]
    if (mutations.includes(action))
      return risk('high', 'SYSTEM_CONFIG_MUTATION', '可能修改或导出系统注册表或服务配置')
    return
  }
  if (program === 'systemctl' || program === 'service') {
    const action =
      program === 'systemctl' ? commandPrefix(args, systemctlOptions).operands[0] : lower[1]
    if (['poweroff', 'reboot', 'halt', 'suspend', 'hibernate', 'switch-root'].includes(action))
      return risk('critical', 'SYSTEM_POWER_ACTION', '禁止改变系统运行状态')
    if (serviceMutations.has(action))
      return risk('high', 'SERVICE_MUTATION', '可能改变系统服务状态或配置')
    // 未命中服务变更或电源操作时不推断风险。
  }

  if (/^(?:mshta|rundll32|regsvr32|cscript|wscript|eval|exec)$/.test(program))
    return risk('high', 'EXTERNAL_EXECUTION', '无法静态确认动态执行器或外部工具的实际行为')
}
