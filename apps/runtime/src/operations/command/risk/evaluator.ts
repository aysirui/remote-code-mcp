import type { LocalCommand } from '../../../workspace/state'

import { analyzeCommand, type CommandAnalysis, strongest } from './analysis/command-analyzer'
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

/** 静态风险入口：明确禁止优先，其他匹配结果按最高风险合并；未识别行为须审批。 */
function evaluateStaticRisk(
  command: LocalCommand,
  registered: boolean,
  declaredProjectScript = false,
): CommandRisk {
  const context = { ...normalizeCommand(command, registered), declaredProjectScript }
  const matches: CommandRisk[] = []
  for (const rule of rules) {
    const result = rule(context)
    if (result) matches.push(result)
  }
  // 临时命令不能指定路径，本机登记的固定路径仍需通过所有领域规则。
  if (!registered && /[\\/]/.test(context.executable))
    return risk(
      'critical',
      'UNREGISTERED_EXECUTABLE_PATH',
      '临时命令仅支持程序名，固定程序路径须由本机登记',
    )
  return matches.length
    ? strongest(...matches)
    : risk('unknown', 'UNRECOGNIZED_COMMAND', '无法确定该命令的实际行为，须人工确认')
}

/** 本地登记只做静态边界校验；实际执行前必须结合工作区上下文。 */
export function evaluateCommandRisk(command: LocalCommand, registered: boolean): CommandRisk {
  return evaluateStaticRisk(command, registered)
}

/** 风险及实际执行计划由同一次本机分析产生；分析证据供审批与执行复核。 */
export function assessCommandRisk(
  command: LocalCommand,
  registered: boolean,
  root: string,
): CommandAnalysis {
  const staticRisk = evaluateStaticRisk(command, registered)
  if (staticRisk.level === 'critical')
    return {
      risk: staticRisk,
      target: { executable: command.executable, args: command.args },
      evidence: [],
      findings: [staticRisk],
    }
  return analyzeCommand(command, registered, root, evaluateStaticRisk)
}
