/**
 * 命令安全规则的判定等级，用于审批决策及安全拦截。
 * normal：未命中明确限制，按工作区授权执行，不代表程序已通过安全验证。
 * high：命中敏感操作规则，无论工作区是否完全允许均须人工审批。
 * critical：命中硬性禁止规则或专用工具边界，不能通过审批放行。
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

/** 安全规则共享的命令上下文，仅用于规则匹配，不改变实际执行参数。 */
export interface CommandRiskContext {
  /** 规范化的程序名，统一大小写及常见可执行文件后缀。 */
  program: string
  /** 原始可执行程序名称或路径。 */
  executable: string
  /** 原始参数数组，保留大小写、顺序及参数边界。 */
  args: string[]
  /** 参数的小写副本，供不区分大小写的规则匹配使用。 */
  lower: string[]
  /** 是否匹配 Runtime 内置或本机登记命令，不代表可以绕过安全规则。 */
  registered: boolean
}

/** 单条安全规则的处理函数；返回 undefined 表示该规则未命中。 */
export type CommandRiskRule = (context: CommandRiskContext) => CommandRisk | undefined
