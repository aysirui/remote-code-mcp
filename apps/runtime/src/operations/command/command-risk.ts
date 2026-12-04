import path from 'node:path'

import type { LocalCommand } from '../../workspace/state'

export type CommandRisk = 'normal' | 'approval' | 'deny'

/** 只识别可见的直接操作和常见风险入口；不保证脚本行为，也不是 OS 沙箱。 */
export function evaluateCommandRisk(command: LocalCommand, trusted: boolean): CommandRisk {
  const program = path.win32
    .basename(command.executable)
    .toLowerCase()
    .replace(/\.(?:exe|com)$/, '')
  const args = command.args
  const lower = args.map((arg) => arg.toLowerCase())

  // 禁止直接执行磁盘管理、关机、权限提升，以及绕过独立文件/Git 工具的删除和 Shell。
  // 文件删除必须通过 file.delete，由路径检查及真实条目数决定是否强制审批。
  if (
    /^(?:mkfs(?:\..+)?|diskpart|format|fdisk|parted|shutdown|reboot|halt|poweroff|sudo|runas|dd|rm|rmdir|del|erase|remove-item|unlink|shred|git|sh|bash|zsh|fish|cmd|powershell|pwsh)$/.test(
      program,
    ) ||
    (program === 'find' && lower.includes('-delete'))
  )
    return 'deny'

  // 此类操作即便登记在白名单内，也不允许免审批。
  if (
    /^(?:chmod|chown|chgrp|icacls|takeown|reg|sc|systemctl|service|kill|taskkill|mv|move|robocopy|rsync|xargs|env|busybox|wsl|ssh|nohup|timeout|nice|stdbuf)$/.test(
      program,
    ) ||
    (program === 'find' &&
      lower.some((arg) => ['-exec', '-execdir', '-ok', '-okdir'].includes(arg))) ||
    (/^(?:npm|pnpm|yarn|bun)$/.test(program) &&
      lower.some((arg) => ['publish', 'unpublish', 'deprecate', 'config'].includes(arg)))
  )
    return 'approval'

  // 固定的本地登记任务是用户主动授予的信任；其脚本和依赖仍可能改变。
  if (trusted) return 'normal'

  // 路径指定的程序及动态代码执行、临时下载执行入口必须经人工确认。
  if (/[\\/]/.test(command.executable)) return 'approval'
  if (/^(?:npx|bunx|eval|exec)$/.test(program)) return 'approval'
  if (
    /^(?:node|python3?|pythonw|deno|bun|ruby|perl|php|lua)$/.test(program) &&
    lower.some(
      (arg) =>
        /^(?:-e.+|-c.+|-p.+|-r.+|--eval(?:=.+)?|--print(?:=.+)?|--require(?:=.+)?|--import(?:=.+)?|eval)$/.test(
          arg,
        ) || ['-e', '-c', '-p', '-r'].includes(arg),
    )
  )
    return 'approval'
  if (
    /^(?:npm|pnpm|yarn|bun)$/.test(program) &&
    lower.some((arg) => ['exec', 'dlx', 'x'].includes(arg))
  )
    return 'approval'
  if (args.some((arg) => /[;&|<>$\x60\r\n]/.test(arg))) return 'approval'
  return 'normal'
}
