import type { LocalCommand } from '../../../workspace/state'

import { normalizeCommand } from './normalize'
import { evaluateDevelopmentRisk } from './rules/development'
import { evaluateFilesystemRisk } from './rules/filesystem'
import { evaluateGitRisk } from './rules/git'
import { evaluateInterpreterRisk } from './rules/interpreter'
import { evaluatePackageManagerRisk } from './rules/package-manager'
import { evaluateSystemRisk } from './rules/system'
import { type CommandRisk, type CommandRiskRule, risk } from './types'

/** 领域规则按明确边界、解释器特殊行为、包管理器和常规开发场景排序。 */
const rules: readonly CommandRiskRule[] = [
  evaluateGitRisk,
  evaluateFilesystemRisk,
  evaluateSystemRisk,
  evaluateInterpreterRisk,
  evaluatePackageManagerRisk,
  evaluateDevelopmentRisk,
]

/** 统一风险入口：明确禁止优先，其余取首个具体领域结果；未识别行为须审批。 */
export function evaluateCommandRisk(command: LocalCommand, registered: boolean): CommandRisk {
  const context = normalizeCommand(command, registered)
  let matched: CommandRisk | undefined
  for (const rule of rules) {
    const result = rule(context)
    if (result?.level === 'critical') return result
    matched ??= result
  }
  // 临时命令不能指定路径，本机登记的固定路径仍需通过所有领域规则。
  if (!registered && /[\\/]/.test(context.executable))
    return risk(
      'critical',
      'UNREGISTERED_EXECUTABLE_PATH',
      '临时命令仅支持程序名，固定程序路径须由本机登记',
    )
  return matched ?? risk('unknown', 'UNRECOGNIZED_COMMAND', '无法确定该命令的实际行为，须人工确认')
}
