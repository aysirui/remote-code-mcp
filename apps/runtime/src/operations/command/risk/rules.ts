import path from 'node:path'

import { isSensitive } from '../../../workspace/filesystem/path-safety'

import { type CommandRisk, risk } from './types'

const deletion = /^(?:rm|rmdir|rd|del|erase|remove-item|unlink|rimraf)$/
const fileMutation =
  /^(?:touch|mkdir|md|cp|copy|copy-item|xcopy|robocopy|rsync|mv|move|move-item|rename|ren|rename-item|tee|truncate|set-content|add-content|out-file|new-item|install)$/
const literalFileProgram =
  /^(?:cat|head|tail|type|more|less|bat|tac|ls|dir|tree|stat|file|wc|get-content|get-childitem|get-item)$/
const gitMutation = new Set([
  'add',
  'commit',
  'push',
  'pull',
  'fetch',
  'switch',
  'checkout',
  'restore',
  'reset',
  'clean',
  'merge',
  'rebase',
  'cherry-pick',
  'revert',
  'stash',
  'branch',
  'tag',
  'config',
  'remote',
  'worktree',
  'submodule',
  'update-ref',
  'init',
  'clone',
  'rm',
  'mv',
  'apply',
])
const systemMutation = new Set([
  'start',
  'stop',
  'restart',
  'reload',
  'enable',
  'disable',
  'mask',
  'unmask',
  'edit',
  'daemon-reload',
  'kill',
])

/** 只检查已知程序的显式路径操作数；不把任意 CLI 参数当作文件路径。 */
function outsideOrSensitive(value: string) {
  if (value.startsWith('-')) return false
  const normalized = value.replaceAll('\\', '/')
  return (
    path.posix.isAbsolute(normalized) ||
    /^[a-z]:/i.test(normalized) ||
    normalized.split('/').some((segment) => segment === '..' || isSensitive(segment))
  )
}

/** 基础误操作防护，不是命令语义分析器或沙箱。 */
export function evaluateDirectRisk(program: string, args: string[]): CommandRisk | undefined {
  const [action = '', option = ''] = args
  const infoOnly = args.length === 1 && ['--help', '--version'].includes(action)
  if (infoOnly) return

  if (
    /^(?:mkfs(?:\..+)?|diskpart|format|fdisk|parted|shutdown|reboot|halt|poweroff|sudo|runas|dd|shred)$/.test(
      program,
    )
  )
    return risk(
      'critical',
      'SYSTEM_DESTRUCTION_OR_ELEVATION',
      '禁止直接磁盘破坏、系统电源或权限提升操作',
    )
  if (/^(?:sh|bash|zsh|fish|cmd|powershell|pwsh)$/.test(program))
    return risk('critical', 'SHELL_EXECUTABLE_DENIED', '不支持直接 Shell 表达式')

  const deleting = deletion.test(program) || (program === 'find' && args.includes('-delete'))
  if (
    deleting &&
    args.some((arg) => {
      if (arg.startsWith('-')) return false
      const normalized = path.posix.normalize(arg.replaceAll('\\', '/'))
      return outsideOrSensitive(arg) || /^(?:\.{1,2}|\*|\*\*)\/?$/.test(normalized)
    })
  )
    return risk(
      'critical',
      'FILESYSTEM_ROOT_DELETE',
      '禁止直接删除根目录、敏感路径、工作区外或无边界目标',
    )

  if (
    (deleting || fileMutation.test(program) || literalFileProgram.test(program)) &&
    args.some(outsideOrSensitive)
  )
    return risk('critical', 'FILESYSTEM_PROTECTED_PATH', '禁止直接访问明确的敏感路径或工作区外路径')

  if (
    /^(?:chmod|chown|chgrp|takeown)$/.test(program) &&
    args.some((arg) => /^(?:\/+|[a-z]:[\\/]+)$/i.test(arg))
  )
    return risk('critical', 'FILESYSTEM_ROOT_PERMISSION', '禁止直接修改磁盘根目录权限或所有者')

  if (program === 'git') {
    // 只识别常见直接子命令，不解析全局选项、别名或完整 Git 参数语法。
    if (
      action === 'push' &&
      args
        .slice(1)
        .some(
          (arg) =>
            arg === '-f' ||
            arg === '--mirror' ||
            /^--force(?:-with-lease|-if-includes)?(?:=|$)/.test(arg) ||
            arg.startsWith('+'),
        )
    )
      return risk('critical', 'GIT_FORCE_PUSH_DENIED', '禁止直接强制推送')
    const separator = args.indexOf('--')
    if (separator >= 0 && args.slice(separator + 1).some(outsideOrSensitive))
      return risk(
        'critical',
        'FILESYSTEM_PROTECTED_PATH',
        '禁止直接访问明确的敏感路径或工作区外路径',
      )
    // 只覆盖明确路径参数和对象路径，不尝试推断其他 Git 引用或 pathspec 的含义。
    if (
      (['add', 'rm', 'mv', 'restore'].includes(action) && args.slice(1).some(outsideOrSensitive)) ||
      (action === 'show' &&
        args.slice(1).some((arg) => {
          const colon = arg.indexOf(':')
          return !arg.startsWith('-') && colon >= 0 && outsideOrSensitive(arg.slice(colon + 1))
        }))
    )
      return risk(
        'critical',
        'FILESYSTEM_PROTECTED_PATH',
        '禁止直接访问明确的敏感路径或工作区外路径',
      )
    if (
      gitMutation.has(action) ||
      (action.startsWith('-') && !['--help', '--version'].includes(action))
    )
      return risk(
        'high',
        'GIT_DIRECT_ACTION',
        '直接 Git 修改或配置操作须确认；常规操作优先使用 Git 专用工具',
      )
    return
  }

  if (
    deleting ||
    fileMutation.test(program) ||
    (program === 'sed' && args.some((arg) => /^-i|^--in-place/.test(arg))) ||
    (program === 'find' && args.some((arg) => ['-exec', '-execdir', '-ok', '-okdir'].includes(arg)))
  )
    return risk(
      'high',
      'FILESYSTEM_DIRECT_MUTATION',
      '直接文件修改或扩展执行须确认；常规操作优先使用 File 专用工具',
    )

  const systemAction = program === 'service' ? option : action
  if (
    program === 'systemctl' &&
    ['poweroff', 'reboot', 'halt', 'suspend', 'hibernate', 'switch-root'].includes(action)
  )
    return risk('critical', 'SYSTEM_POWER_ACTION', '禁止直接改变系统运行状态')

  if (
    /^(?:chmod|chown|chgrp|takeown|kill|taskkill|xargs|env|busybox|wsl|ssh|nohup|timeout|nice|stdbuf|mshta|rundll32|regsvr32|cscript|wscript)$/.test(
      program,
    ) ||
    (['systemctl', 'service'].includes(program) && systemMutation.has(systemAction)) ||
    (program === 'reg' &&
      ['add', 'delete', 'copy', 'restore', 'import', 'export', 'load', 'unload', 'save'].includes(
        action,
      )) ||
    (program === 'sc' &&
      ['create', 'delete', 'config', 'start', 'stop', 'pause', 'continue'].includes(action)) ||
    (program === 'icacls' &&
      args.some((arg) =>
        /^\/(?:grant|deny|remove|reset|inheritance|setowner|restore|save|setintegritylevel)(?::.*)?$/i.test(
          arg,
        ),
      ))
  )
    return risk('high', 'SYSTEM_OR_WRAPPER_ACTION', '直接系统修改或外部执行器须人工确认')

  if (
    (/^(?:node|bun)$/.test(program) &&
      (/^(?:-[epr]|--(?:eval|print|require|import|preload|loader)(?:=|$))/.test(action) ||
        (program === 'bun' && action === 'eval'))) ||
    (/^python(?:3(?:\.\d+)*)?w?$/.test(program) && /^-[bBdEiIOPqRsSuvx]*c/.test(action)) ||
    (program === 'deno' && action === 'eval')
  )
    return risk('high', 'INTERPRETER_INLINE_CODE', '直接动态执行代码须人工确认')

  if (
    (['npx', 'bunx'].includes(program) && !['--no', '--no-install'].includes(action)) ||
    (['npm', 'pnpm', 'yarn', 'bun'].includes(program) &&
      (['publish', 'unpublish', 'deprecate', 'dlx', 'x'].includes(action) ||
        (action === 'config' &&
          ['set', 'delete', 'unset', 'edit', 'add', 'remove'].includes(option)) ||
        (program === 'npm' && action === 'exec' && !['--no', '--no-install'].includes(option))))
  )
    return risk('high', 'PACKAGE_EXTERNAL_ACTION', '直接外部软件包执行、发布或配置修改须人工确认')
}
