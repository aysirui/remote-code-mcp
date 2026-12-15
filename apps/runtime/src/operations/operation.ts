import type {
  CommandAudit,
  CommandExecutionInfo,
  GitCommitReceipt,
  GitRemoteProgress,
  RpcRequest,
  RuntimeSettings,
} from '@rcm/protocol'

import type { LocalWorkspace } from '../workspace/state'

import type { FileTransferContext } from './file/core/transfer'

export interface OperationApprovalContext {
  /** 本机审批界面展示的操作目标。 */
  path: string
  /** 本机可见的完整操作预览。 */
  preview: string
  /** 审批绑定的资源指纹；无需绑定资源的只读操作可省略。 */
  fingerprint?: string
  /** 可发送到外部审批渠道的详情，不包含仅本机可见的正文。 */
  externalDetails?: string
  /** 可快捷确认的短小明确操作候选；通知仍须检查完整性、风险说明及本机设置。 */
  quickApprovalText?: string
  bytes?: number
  truncated?: boolean
  itemCount?: number
  command?: {
    text: string
    cwd: string
    /** 与 Bot 审批摘要一致的工作区内目录文案，不含本机绝对路径。 */
    directoryLabel?: string
    registered: boolean
    reason?: string
  }
}

export interface ExecutionContext {
  /** 已批准的资源指纹，用于执行前复核。 */
  expectedFingerprint?: string
  requestId?: string
  /** 连接结束或请求截止时取消已启动的沙箱任务。 */
  commandSignal?: AbortSignal
  fileTransfer?: FileTransferContext
  onCommandExecution?: (command: CommandAudit) => void
  onCommandExecutionInfo?: (info: CommandExecutionInfo) => void
  /** RPC 截止时间（Unix 毫秒）。 */
  deadline?: number
  /** 是否生成提交结果通知附加信息。 */
  notifyResult?: boolean
  /** 成功提交后向调用方提供实际提交回执。 */
  onGitCommitReceipt?: (receipt: GitCommitReceipt) => void
  /** 远程拉取已确认的执行阶段，仅供结果通知与诊断。 */
  onGitRemoteProgress?: (progress: GitRemoteProgress) => void
}

/** 所有 Runtime RPC 操作共用生命周期；领域各自实现安全和业务规则。 */
export interface OperationHandler {
  /** 领域需要覆盖默认工作区审批策略时提供。 */
  requiresApproval?(workspace: LocalWorkspace, raw: unknown): boolean | Promise<boolean>
  /** 领域自有审批时间预算；普通 RPC 使用公共截止时间规则。 */
  approvalWaitMs?(request: RpcRequest, timeoutMs: number): number
  validate(
    workspace: LocalWorkspace,
    raw: unknown,
    settings: RuntimeSettings,
    deadline?: number,
  ): Promise<void>
  approval(
    workspace: LocalWorkspace,
    raw: unknown,
    settings: RuntimeSettings,
  ): OperationApprovalContext | Promise<OperationApprovalContext>
  execute(
    workspace: LocalWorkspace,
    raw: unknown,
    settings: RuntimeSettings,
    options: ExecutionContext,
  ): Promise<unknown>
}
