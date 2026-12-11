import path from 'node:path'

import { type CommandRiskRule, normal, risk } from '../types'

/** 直接文件操作必须经 File 工具；只对可核验项目脚本的清理副作用保留开发任务模型。 */
export const evaluateFilesystemRisk: CommandRiskRule = ({
  program,
  args,
  lower,
  declaredProjectScript,
}) => {
  const deletion =
    /^(?:rm|rmdir|rd|del|erase|remove-item|unlink|shred|rimraf)$/.test(program) ||
    (program === 'find' && lower.includes('-delete'))
  // 明确的根目录、上级目录、绝对路径及无边界通配删除属于危险操作，而非普通工具误用。
  if (
    deletion &&
    args.some((arg) => {
      if (arg.startsWith('-') && arg !== '-') return false
      const normalized = arg.replaceAll('\\', '/')
      const resolved = path.posix.normalize(normalized)
      return (
        path.posix.isAbsolute(normalized) ||
        path.win32.isAbsolute(arg) ||
        /^(?:[a-z]:|\.{1,2}|\*|\*\*)\/?$/i.test(resolved) ||
        normalized.split('/').includes('..')
      )
    })
  )
    return risk('critical', 'FILESYSTEM_ROOT_DELETE', '禁止删除根目录、工作区外路径或无边界目标')
  if (program === 'rimraf' && declaredProjectScript) return undefined
  if (
    /^(?:cat|head|tail|type|more|less|bat|tac|ls|dir|tree|stat|file|wc|grep|egrep|fgrep|rg|find|findstr|fd|get-content|get-childitem|get-item|select-string|set-content|add-content|out-file|new-item|tee|truncate|touch|mkdir|md|cp|copy|copy-item|xcopy|robocopy|rsync|mv|move|move-item|rename|ren|rename-item|rm|rmdir|rd|del|erase|remove-item|unlink|shred|rimraf|sed|awk|gawk|dd|install)$/.test(
      program,
    )
  ) {
    if (args.length === 1 && ['--help', '--version'].includes(args[0])) return normal
    if (
      program === 'find' &&
      args.some((arg) => ['-exec', '-execdir', '-ok', '-okdir'].includes(arg))
    )
      return risk('critical', 'FILESYSTEM_EXTERNAL_EXECUTION', '禁止通过文件搜索工具执行其他程序')
    if (program === 'dd' || program === 'shred')
      return risk('critical', 'FILESYSTEM_RAW_MUTATION', '禁止直接执行原始设备写入或不可恢复的擦除')
    return risk(
      'critical',
      'FILE_TOOL_REQUIRED',
      '直接文件查询、读写、创建、复制、移动或删除必须使用 File 专用工具',
    )
  }

  // 对权限变更的明确根目录目标执行硬拒绝；普通文件目标仍交给用户审批。
  if (
    /^(?:chmod|chown|chgrp|takeown)$/.test(program) &&
    args.some((arg) => /^(?:\/+|[a-z]:[\\/]+)$/i.test(arg))
  )
    return risk('critical', 'FILESYSTEM_ROOT_PERMISSION', '禁止直接修改磁盘根目录权限或所有者')

  if (/^(?:chmod|chown|chgrp|takeown)$/.test(program)) {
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
}
