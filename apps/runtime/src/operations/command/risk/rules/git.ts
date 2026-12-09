import { type CommandRiskRule, risk } from '../types'

/** Git 操作须经独立工具，保留仓库校验及 Git 权限边界。 */
export const evaluateGitRisk: CommandRiskRule = ({ program }) => {
  if (program === 'git')
    return risk(
      'critical',
      'DEDICATED_TOOL_REQUIRED',
      '文件删除、移动和 Git 操作必须使用相应的专用工具',
    )
}
