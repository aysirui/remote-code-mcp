/**
 * 命令安全规则的判定等级，用于审批决策及安全拦截。
 * normal：未命中明确限制，按工作区授权执行，不代表程序已通过安全验证。
 * high：命中敏感操作规则，无论工作区是否完全允许均须人工审批。
 * critical：命中明确禁止规则，不能通过审批放行。
 */
export type CommandRiskLevel = 'normal' | 'high' | 'critical'

/** 单条安全规则的判定结果，供审批决策、通知及本地日志使用。 */
export interface CommandRisk {
  /** 规则判定等级。 */
  level: CommandRiskLevel
  /** 稳定的规则标识，用于定位拦截或强制审批原因。 */
  ruleId: string
  /** 面向用户的中文原因说明。 */
  reason: string
}

/** 未命中明确安全限制时的默认结果，由工作区授权策略决定是否执行。 */
export const normal: CommandRisk = {
  level: 'normal',
  ruleId: 'NO_EXPLICIT_RESTRICTION',
  reason: '未命中明确安全规则，按工作区授权执行（不代表程序经过安全验证）',
}

/** 统一构造安全规则结果，保持规则标识与原因说明独立。 */
export const risk = (level: CommandRiskLevel, ruleId: string, reason: string): CommandRisk => ({
  level,
  ruleId,
  reason,
})
