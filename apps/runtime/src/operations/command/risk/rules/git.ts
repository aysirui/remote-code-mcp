import { type CommandRiskRule, risk } from '../types'

/** Git 操作须经独立工具，保留仓库校验及 Git 权限边界。 */
export const evaluateGitRisk: CommandRiskRule = ({ program }) => {
  if (program === 'git')
    return risk('critical', 'GIT_TOOL_REQUIRED', 'Git 操作必须使用 Git 专用工具')
}
