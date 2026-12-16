import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { formatApprovalCommand, operationPolicyKeys } from '@rcm/protocol'

import { type LocalWorkspace, policyForOperation } from '../../../workspace/state'
import { resolveCommandRequest } from '../core/registry'
import { resolvePathProgram } from '../execution/executable-resolver'
import { type CommandRisk, evaluateCommandRisk } from '../risk'

/** 安全拦截附带临时命令文本供通知使用。错误正文只包含公开错误码。 */
export class CommandSafetyError extends Error {
  constructor(
    readonly commandText: string,
    readonly risk: CommandRisk,
  ) {
    super('COMMAND_SAFETY_DENIED')
  }
}

/**
 * 统一命令授权决策，供审批队列和执行器复用。
 * 禁止策略优先拒绝；明确禁止规则不可审批；高风险评级仅在审批执行模式下触发审批。
 * File/Git 权限共同约束通用执行；任一领域要求审批时，登记命令也不能免审批。
 */
export function commandDecision(w: LocalWorkspace, input: unknown) {
  const policy = policyForOperation(w, 'command.run')
  if (policy === 'deny') throw Error('POLICY_DENIED')
  // 登记项只能豁免命令本身的审批，其他权限由协议定义，通用子进程无法保证只做单一领域操作。
  const domainApproval =
    policy === 'approval' &&
    operationPolicyKeys('command.run').some(
      (key) => key !== 'command' && w.policies[key] === 'approval',
    )
  const resolved = resolveCommandRequest(w, input)
  const risk = evaluateCommandRisk(resolved.command, resolved.registered)
  if (risk.level === 'critical')
    throw new CommandSafetyError(
      formatApprovalCommand(resolved.command.executable, resolved.command.args),
      risk,
    )
  // 保留原程序的参数及工作目录，不重写包管理器的执行语义。
  const { executable, args } = resolved.command
  const target = {
    executable: resolvePathProgram(executable, w.root) ?? executable,
    args,
    cwd: w.root,
  }
  return {
    ...resolved,
    risk,
    target,
    sandboxPolicy: w.sandboxPolicy,
    requiresApproval:
      domainApproval || (policy === 'approval' && (risk.level === 'high' || !resolved.registered)),
  }
}

/** RPC 审批入口复用完整决策，不能仅检查工作区配置。 */
export function commandRequiresApproval(w: LocalWorkspace, input: unknown): boolean {
  return commandDecision(w, input).requiresApproval
}

/** 绑定实际命令、执行计划及入口文件身份，避免批准被用于其他请求。不是对项目代码的安全证明。 */
export function commandFingerprint(decision: ReturnType<typeof commandDecision>): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        decision.command,
        decision.target,
        decision.sandboxPolicy,
        fileIdentity(decision.target.executable),
        fileIdentity(path.join(decision.target.cwd, 'package.json')),
        decision.risk.level,
        decision.risk.ruleId,
      ]),
    )
    .digest('hex')
}

/** 只记录入口和根清单的元数据，不递归扫描项目或依赖。 */
function fileIdentity(file: string): string | undefined {
  if (!path.isAbsolute(file)) return
  try {
    const stat = fs.statSync(file, { bigint: true })
    return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
  } catch {
    return
  }
}
