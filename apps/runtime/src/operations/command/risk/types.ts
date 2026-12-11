/** 风险等级不直接代表执行权限，审批决策还需结合工作区策略。 */
export type CommandRiskLevel = 'normal' | 'unknown' | 'high' | 'critical'

/** 固定规则返回结构化风险，原因仅使用预定义文案，不包含用户输入。 */
export interface CommandRisk {
  /** 正常、未知、高风险、明确禁止。 */
  level: CommandRiskLevel
  /** 稳定规则标识，用于诊断及审批说明。 */
  ruleId: string
  /** 用户可理解的分类原因。 */
  reason: string
}

/** 已识别的开发或查询操作。 */
export const normal: CommandRisk = {
  level: 'normal',
  ruleId: 'KNOWN_DEVELOPMENT_COMMAND',
  reason: '已识别的开发或查询操作（信任已授权项目，不代表代码经过沙箱隔离）',
}
/** 构造固定规则的结构化风险结果。 */
export const risk = (level: CommandRiskLevel, ruleId: string, reason: string): CommandRisk => ({
  level,
  ruleId,
  reason,
})

/** 规范化后的程序及参数；保留原始参数大小写和边界。 */
export interface CommandRiskContext {
  /** 规范化的程序名称，不包含目录及 exe/com 后缀。 */
  program: string
  /** 原始可执行程序路径。 */
  executable: string
  /** 原始参数数组。 */
  args: string[]
  /** 仅供不区分大小写的规则匹配。 */
  lower: string[]
  /** 是否匹配本机登记或内置命令。 */
  registered: boolean
  /** 来自已声明项目脚本的原始字面量参数，不含客户端追加参数。 */
  declaredProjectScript?: boolean
}

/** 未匹配时返回 undefined，由评估器继续匹配其他领域。 */
export type CommandRiskRule = (context: CommandRiskContext) => CommandRisk | undefined
