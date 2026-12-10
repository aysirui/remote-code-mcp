import { type CommandRiskRule, normal, risk } from '../types'

/** 文件删除、移动、权限变更及 find 操作，保留专用工具边界。 */
export const evaluateFilesystemRisk: CommandRiskRule = ({ program, args, lower }) => {
  if (
    /^(?:rm|rmdir|del|erase|remove-item|unlink|shred|mv|move)$/.test(program) ||
    (program === 'find' && lower.includes('-delete'))
  )
    return risk(
      'critical',
      'DEDICATED_TOOL_REQUIRED',
      '文件删除、移动和 Git 操作必须使用相应的专用工具',
    )
  // rimraf 是递归删除工具；无论是否经项目脚本调用，明确的磁盘或当前项目根目录删除不得放行。
  if (
    program === 'rimraf' &&
    args.some((arg) => /^(?:[\\/]+|[a-z]:[\\/]*|\.{1,2}(?:[\\/]+)?)$/i.test(arg))
  )
    return risk('critical', 'FILESYSTEM_ROOT_DELETE', '禁止直接递归删除磁盘或项目根目录')
  // 对权限变更的明确根目录目标执行硬拒绝；普通文件目标仍交给用户审批。
  if (
    /^(?:chmod|chown|chgrp|takeown)$/.test(program) &&
    args.some((arg) => /^(?:\/+|[a-z]:[\\/]+)$/i.test(arg))
  )
    return risk('critical', 'FILESYSTEM_ROOT_PERMISSION', '禁止直接修改磁盘根目录权限或所有者')

  if (/^(?:chmod|chown|chgrp|takeown|robocopy|rsync)$/.test(program)) {
    if (args.length === 1 && ['--help', '--version'].includes(args[0])) return normal
    return risk(
      'high',
      'SYSTEM_OR_WRAPPER_ACTION',
      '可能修改权限、进程、文件或启动其他程序，须人工确认',
    )
  }
  if (program === 'icacls') {
    if (
      lower.some((arg) =>
        /^\/(?:grant|deny|remove|reset|inheritance|setowner|restore|save|setintegritylevel)(?::.*)?$/.test(
          arg,
        ),
      )
    )
      return risk('high', 'ACL_MUTATION', '可能修改或导出文件访问控制信息')
    if (lower.length === 1 || lower.includes('/verify')) return normal
    return risk('unknown', 'ACL_UNKNOWN_ACTION', '无法确定访问控制操作')
  }

  if (
    program === 'find' &&
    args.some((arg) => ['-exec', '-execdir', '-ok', '-okdir'].includes(arg))
  )
    return risk('unknown', 'FIND_EXECUTION', 'find 将执行其他程序')
}
