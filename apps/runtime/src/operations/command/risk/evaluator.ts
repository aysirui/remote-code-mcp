import type { LocalCommand } from '../../../workspace/state'

import { normalizeCommand } from './normalize'
import { evaluateFilesystemRisk } from './rules/filesystem'
import { evaluateGitRisk } from './rules/git'
import { evaluateInterpreterRisk } from './rules/interpreter'
import { evaluatePackageManagerRisk, explicitChild } from './rules/package-manager'
import { evaluateSystemRisk } from './rules/system'
import { type CommandRisk, type CommandRiskRule, normal, risk } from './types'

/** 集中组织明确的安全规则；不维护常规开发工具画像或安全白名单。 */
const rules: readonly CommandRiskRule[] = [
  evaluateGitRisk,
  evaluateFilesystemRisk,
  evaluateSystemRisk,
  evaluateInterpreterRisk,
  evaluatePackageManagerRisk,
]

/**
 * 仅检查直接请求及明确的包装器子命令，不读取项目脚本、依赖或推断任意 CLI 参数。
 * 无规则命中不代表安全，只表示应交由用户授权策略决定。
 */
export function evaluateCommandRisk(command: LocalCommand, registered: boolean): CommandRisk {
  const context = normalizeCommand(command, registered)
  // 临时请求仅接受程序名，显式执行路径需要由本机登记。
  if (!registered && /[\\/]/.test(context.executable))
    return risk(
      'critical',
      'UNREGISTERED_EXECUTABLE_PATH',
      '临时命令仅支持程序名，固定程序路径须由本机登记',
    )

  let result = normal
  let current = context
  // 仅检查可明确提取的包装器子命令，限制遍历深度，不展开项目脚本或程序内部行为。
  for (let depth = 0; depth < 20; depth++) {
    for (const rule of rules) {
      const match = rule(current)
      // 硬性禁止优先于强制审批；具体安全拦截优先于通用工具选择错误。
      if (match?.level === 'critical') {
        if (
          result.level !== 'critical' ||
          ['FILE_TOOL_REQUIRED', 'GIT_TOOL_REQUIRED'].includes(result.ruleId)
        )
          result = match
      } else if (match?.level === 'high' && result.level === 'normal') result = match
    }
    const child = explicitChild(current)
    if (!child) return result
    current = normalizeCommand({ ...command, executable: child[0], args: child.slice(1) }, false)
  }
  return result
}
