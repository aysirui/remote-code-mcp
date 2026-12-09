import { createHash } from 'node:crypto'

import { formatApprovalCommand } from '@rcm/protocol'

import { type LocalCommand, type LocalWorkspace, policyForOperation } from '../../workspace/state'

import { resolveCommandRequest } from './command-registry'
import { type CommandRisk, evaluateCommandRisk } from './risk'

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
  const risk = evaluateCommandRisk(resolved.command, trusted)
  if (risk.level === 'critical')
    throw new CommandSafetyError(
      formatApprovalCommand(resolved.command.executable, resolved.command.args),
      risk,
    )
  return {
    ...resolved,
    risk,
    requiresApproval: policy === 'approval' || risk.level !== 'normal',
  }
}

/** RPC 审批入口复用完整决策，不能仅检查工作区配置。 */
export function commandRequiresApproval(w: LocalWorkspace, input: unknown): boolean {
  return commandDecision(w, input).requiresApproval
}

/** 等待审批期间禁止替换实际命令；通知偏好不参与审批资源核验。 */
export function commandFingerprint(command: LocalCommand): string {
  const { failureNotification: _notification, ...definition } = command
  return createHash('sha256').update(JSON.stringify(definition)).digest('hex')
}
