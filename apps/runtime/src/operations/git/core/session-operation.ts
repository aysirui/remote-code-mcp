import {
  type GitOperation,
  gitOperationTimeoutMs,
  gitPreparationTimeoutMs,
  OperationDefinitions,
  type RuntimeSettings,
  ToolInputs,
} from '@rcm/protocol'

import { assertSafeRelativePath } from '../../../workspace/filesystem/path-safety'
import { type LocalWorkspace, policyForOperation } from '../../../workspace/state'
import type { OperationHandler } from '../../operation'
import { gitRequiresApproval } from '../approval/policy'

import { createMutationContext, type MutationContext, type MutationPlan } from './mutation-plan'
import { type GitSession, openGitSession } from './session'
import { gitDeadline } from './timeout'

const externalDetails = '请在本机审批页面核对完整 Git 操作参数及影响。'

function validatePayload(operation: GitOperation, raw: unknown) {
  const payload = ToolInputs[operation].parse(raw)
  if ('path' in payload) assertSafeRelativePath(payload.path, true)
  if ('paths' in payload) for (const file of payload.paths ?? []) assertSafeRelativePath(file)
  return payload
}

function sessionFor(
  workspace: LocalWorkspace,
  operation: GitOperation,
  settings: RuntimeSettings,
  deadline?: number,
  preparing = false,
) {
  const timeout = preparing
    ? gitPreparationTimeoutMs(operation, settings)
    : gitOperationTimeoutMs(operation, settings)
  return openGitSession(workspace, settings, gitDeadline(timeout, deadline))
}

/** 只读会话共用参数前检、会话预算和审批预览；实际查询留在对应业务文件。 */
export function defineSessionQuery(
  operation: GitOperation,
  run: (session: GitSession, raw: unknown) => Promise<unknown>,
): OperationHandler {
  return {
    async validate(workspace, raw, settings, deadline) {
      validatePayload(operation, raw)
      await sessionFor(workspace, operation, settings, deadline)
    },
    approval(_workspace, raw) {
      const payload = ToolInputs[operation].parse(raw)
      return {
        path: 'Git 仓库',
        preview: OperationDefinitions[operation].summary + '\n' + JSON.stringify(payload),
        externalDetails,
      }
    },
    async execute(workspace, raw, settings, { deadline }) {
      return run(await sessionFor(workspace, operation, settings, deadline), raw)
    },
  }
}

/** 修改操作共用审批计划生命周期，领域函数负责生成计划及业务前置条件。 */
export function definePlannedMutation(
  operation: GitOperation,
  prepare: (context: MutationContext, raw: unknown) => Promise<MutationPlan>,
): OperationHandler {
  async function planFor(
    workspace: LocalWorkspace,
    raw: unknown,
    settings: RuntimeSettings,
    deadline?: number,
    preparing = false,
  ) {
    const session = await sessionFor(workspace, operation, settings, deadline, preparing)
    const context = await createMutationContext(session, operation)
    return { session, plan: await prepare(context, raw) }
  }
  return {
    requiresApproval(workspace) {
      return (
        gitRequiresApproval(operation) || policyForOperation(workspace, operation) === 'approval'
      )
    },
    async validate(_workspace, raw) {
      // 完整仓库和业务安全检查在审批计划生成与实际执行时完成，避免重复构造相同计划。
      validatePayload(operation, raw)
    },
    async approval(workspace, raw, settings) {
      const payload = ToolInputs[operation].parse(raw)
      const { plan } = await planFor(workspace, payload, settings, undefined, true)
      return {
        path: plan.path,
        preview: plan.preview,
        fingerprint: plan.fingerprint,
        externalDetails: plan.externalDetails ?? externalDetails,
      }
    },
    async execute(
      workspace,
      raw,
      settings,
      { expectedFingerprint, deadline, onGitRemoteProgress },
    ) {
      const { session, plan } = await planFor(workspace, raw, settings, deadline)
      if (expectedFingerprint && expectedFingerprint !== plan.fingerprint)
        throw Error('GIT_STATE_CHANGED_DURING_APPROVAL')
      session.remaining()
      return plan.execute(onGitRemoteProgress)
    },
  }
}
