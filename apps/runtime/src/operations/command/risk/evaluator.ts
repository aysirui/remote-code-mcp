import path from 'node:path'

import type { LocalCommand } from '../../../workspace/state'

import { evaluateDirectRisk } from './rules'
import { type CommandRisk, normal, risk } from './types'

/**
 * 只检查明确、直接的请求，不展开包装器、脚本、依赖或程序内部行为。
 * 未命中规则不代表安全；通用执行由工作区授权和实际运行环境约束。
 */
export function evaluateCommandRisk(command: LocalCommand, registered: boolean): CommandRisk {
  if (!registered && /[\\/]/.test(command.executable))
    return risk(
      'critical',
      'UNREGISTERED_EXECUTABLE_PATH',
      '临时命令仅支持程序名，固定程序路径须由本机登记',
    )

  const program = path.win32
    .basename(command.executable)
    .toLowerCase()
    .replace(/\.(?:exe|com|cmd|bat|ps1)$/, '')
  return evaluateDirectRisk(program, command.args) ?? normal
}
