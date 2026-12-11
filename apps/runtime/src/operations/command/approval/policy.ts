import { createHash } from 'node:crypto'

import { formatApprovalCommand } from '@rcm/protocol'

import { type LocalWorkspace, policyForOperation } from '../../../workspace/state'
import { resolveCommandRequest } from '../core/registry'
import { assessCommandRisk, type CommandRisk } from '../risk'

/** 安全拦截附带临时命令文本供通知使用。错误正文只包含公开错误码。 */
export class CommandSafetyError extends Error {
  constructor(
    readonly commandText: string,
    readonly risk: CommandRisk,
  ) {
    super('COMMAND_SAFETY_DENIED')
  }
}

/** 安全规则优先于工作区策略；审批与执行复用同一决策入口。 */
export function commandDecision(w: LocalWorkspace, input: unknown) {
  const policy = policyForOperation(w, 'command.run')
  if (policy === 'deny') throw Error('POLICY_DENIED')
  const resolved = resolveCommandRequest(w, input)
  const trusted = resolved.source !== 'temporary'
  const analysis = assessCommandRisk(resolved.command, trusted, w.root)
  const { risk } = analysis
  if (
    risk.level === 'critical' &&
    ['FILE_TOOL_REQUIRED', 'GIT_TOOL_REQUIRED'].includes(risk.ruleId)
  )
    throw Error(risk.ruleId)
  if (risk.level === 'critical')
    throw new CommandSafetyError(
      formatApprovalCommand(resolved.command.executable, resolved.command.args),
      risk,
    )
  return {
    ...resolved,
    risk,
    target: analysis.target,
    evidence: analysis.evidence,
    findings: analysis.findings,
    requiresApproval: policy === 'approval' || risk.level !== 'normal',
  }
}

/** RPC 审批入口复用完整决策，不能仅检查工作区配置。 */
export function commandRequiresApproval(w: LocalWorkspace, input: unknown): boolean {
  return commandDecision(w, input).requiresApproval
}

/** 等待审批期间绑定实际命令、执行计划和已观察的项目资源；改变入口、脚本或风险结论使原审批失效。 */
export function commandFingerprint(decision: ReturnType<typeof commandDecision>): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        decision.command,
        decision.target,
        decision.evidence,
        decision.risk.level,
        decision.risk.ruleId,
        decision.findings,
      ]),
    )
    .digest('hex')
}
