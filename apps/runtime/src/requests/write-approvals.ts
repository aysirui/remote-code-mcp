import { createHash, randomUUID } from 'node:crypto'

import {
  type ApprovalEvent,
  type ApprovalNotice,
  operationLabel,
  RPC_APPROVAL_TIMEOUT_MS,
  type RpcRequest,
} from '@rcm/protocol'

import { logger } from '../logger'
import { operationApprovalContext, operationApprovalWaitMs } from '../operations/dispatch'
import type { LocalWorkspace } from '../workspace/state'

/** 本地审批页面可展示的完整任务；不会把此对象上传或落库。 */
export interface WriteApprovalInfo {
  id: string
  workspaceId: string
  /** 本地审批显示名；启用渠道通知时可作为摘要的一部分。 */
  workspaceName: string
  path: string
  operation: string
  bytes: number
  preview: string
  /** 领域提供的安全通知摘要；完整预览仍仅在本机显示。 */
  externalDetails?: string
  truncated: boolean
  /** 目录删除影响条目数；可包含在通知摘要中。 */
  itemCount: number
  /** 可快捷批准的操作候选，必须结合通知内容完整性与本机设置判断。 */
  quickApprovalText?: string
  /** 命令审批展示实际命令与授权范围；通知用「工作区根目录」代替本机工作目录。 */
  command?: {
    /** 按原顺序展示的程序和完整参数。 */
    text: string
    /** 本机实际执行目录。 */
    cwd: string
    /** 与 Bot 一致的工作目录摘要，不包含本机绝对路径。 */
    directoryLabel?: string
    /** 命令是否已登记；未登记命令的批准仅对本次有效。 */
    registered: boolean
    reason?: string
  }
  createdAt: number
  expiresAt: number
}

/** 终止审批的明确原因，不对外暴露本地审批详情。 */
type ApprovalErrorCode =
  'APPROVAL_DENIED' | 'APPROVAL_EXPIRED' | 'CONNECTION_REPLACED' | 'WORKSPACE_PERMISSION_REVOKED'

interface ApprovalDecision {
  approved: boolean
  /** 未通过时用于区分用户拒绝、超时和授权失效。 */
  errorCode?: ApprovalErrorCode
  requestHash: string
  resourceHash?: string
}

/** 队列内部状态：保存一次性参数指纹和 Promise 回调，不会序列化到磁盘或发送到 Server。 */
interface PendingApproval extends WriteApprovalInfo {
  /** 原始 RPC 标识，仅在内存及诊断日志中关联。 */
  requestId: string
  requestHash: string
  resourceHash?: string
  resolve: (decision: ApprovalDecision) => void
  timeout: ReturnType<typeof setTimeout>
  /** 发卡关联及远程决定所需的临时状态，不落盘。 */
  remote?: { notice: ApprovalNotice; send: (event: ApprovalEvent) => void }
}

/** 单次审批默认等待五分钟；审批上下文只在本机内存短暂展示。 */
export const WRITE_APPROVAL_TIMEOUT_MS = RPC_APPROVAL_TIMEOUT_MS

/** 完整审批上下文仅驻留本机；启用通知时只转发单独构造的摘要。 */
export class WriteApprovalQueue {
  private readonly pending = new Map<string, PendingApproval>()

  /** 由 Runtime 注入本地事件通知器；队列变化时通知审批页面刷新。 */
  constructor(private readonly notify: () => void = () => {}) {}

  /** 获取本地 UI 可用的待处理任务，避免泄露 Promise 处理器。 */
  list(): WriteApprovalInfo[] {
    return [...this.pending.values()].map(
      ({
        id,
        workspaceId,
        workspaceName,
        path,
        operation,
        bytes,
        preview,
        externalDetails,
        truncated,
        itemCount,
        quickApprovalText,
        command,
        createdAt,
        expiresAt,
      }) => ({
        id,
        workspaceId,
        workspaceName,
        path,
        operation,
        bytes,
        preview,
        externalDetails,
        truncated,
        itemCount,
        quickApprovalText,
        command,
        createdAt,
        expiresAt,
      }),
    )
  }

  /** 需要确认的远程请求进入本地审批队列，超时自动拒绝。 */
  async request(
    req: RpcRequest,
    workspace: LocalWorkspace,
    send?: (event: ApprovalEvent) => void,
  ): Promise<ApprovalDecision> {
    if (this.pending.size >= 20) throw Error('TOO_MANY_PENDING_WRITE_APPROVALS')
    const pendingContext = operationApprovalContext(
      workspace,
      req.operation,
      req.payload,
      req.settings,
    )
    // 同步预览立即入队，资源快照仅在确实需要 IO 时等待。
    const context = pendingContext instanceof Promise ? await pendingContext : pendingContext
    const {
      path: pathLabel,
      preview,
      bytes = 0,
      truncated: previewTruncated = false,
      itemCount = 0,
      command,
      fingerprint: resourceHash,
      externalDetails = '',
      quickApprovalText,
    } = context

    const id = randomUUID()
    // 绑定审批时的工作区、操作类型和完整参数；Hash 只保存在本机内存。
    const requestHash = createHash('sha256')
      .update(
        JSON.stringify({
          workspaceId: req.workspaceId,
          operation: req.operation,
          payload: req.payload,
        }),
      )
      .digest('hex')
    const createdAt = Date.now()
    // 普通 RPC 与审批共享等待预算，预留一秒回传审批超时；命令 RPC 已单独预留回传时间。
    const waitMs = operationApprovalWaitMs(
      req,
      req.settings?.approvalTimeoutMs ?? WRITE_APPROVAL_TIMEOUT_MS,
      createdAt,
    )
    const expiresAt = createdAt + waitMs
    const safeToDisplay = !/[\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u.test(
      workspace.name + externalDetails,
    )
    const source = [
      `工作区：${workspace.name.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim() || '未命名工作区'}`,
      `操作：${operationLabel(req.operation)}`,
    ].join('\n')
    const details = externalDetails || preview
    const summary = details ? source + '\n' + details : source
    const showDetails = safeToDisplay && summary.length <= 3000
    const remote =
      req.notifyApproval && send && waitMs > 0
        ? {
            send,
            notice: {
              kind: 'approval-notice' as const,
              requestId: req.id,
              approvalId: id,
              expiresAt,
              summary: showDetails
                ? summary
                : source + '\n此详情无法安全显示，请在 Runtime 中查看。',
            },
          }
        : undefined
    return new Promise((resolve) => {
      const timeout = setTimeout(() => this.complete(id, 'APPROVAL_EXPIRED'), waitMs)
      this.pending.set(id, {
        id,
        requestId: req.id,
        workspaceId: workspace.id,
        workspaceName: workspace.name,
        path: pathLabel,
        operation: req.operation,
        bytes,
        preview,
        externalDetails: externalDetails || undefined,
        truncated: previewTruncated,
        itemCount,
        quickApprovalText,
        command,
        requestHash,
        resourceHash,
        createdAt,
        expiresAt,
        resolve,
        timeout,
        remote,
      })
      logger.info('approval.queued', {
        requestId: req.id,
        approvalId: id,
        workspaceId: workspace.id,
        operation: req.operation,
        workspaceName: workspace.name,
        workspaceRoot: workspace.root,
        path: pathLabel,
        bytes,
        itemCount,
        expiresAt,
        pendingCount: this.pending.size,
      })
      this.notify()
      remote?.send(remote.notice)
    })
  }

  /** 接收本地用户的明确决定；任务只允许完成一次。 */
  answer(
    id: string,
    approved: boolean,
    source: 'local' | 'remote' | 'system-notification' = 'local',
  ): boolean {
    const pending = this.pending.get(id)
    if (!pending) {
      logger.warn('approval.answer_ignored', { approvalId: id, source, code: 'NOT_PENDING' })
      return false
    }
    if (pending.expiresAt <= Date.now()) {
      this.complete(id, 'APPROVAL_EXPIRED')
      return false
    }
    logger.info('approval.answer_accepted', {
      requestId: pending.requestId,
      approvalId: id,
      workspaceId: pending.workspaceId,
      workspaceName: pending.workspaceName,
      approved,
      source,
    })
    return this.complete(id, approved ? undefined : 'APPROVAL_DENIED')
  }

  /** 渠道入口与本机共用一次性审批；只处理匹配的待审批 RPC。 */
  answerRemote(requestId: string, approvalId: string, approved: boolean): boolean {
    const notice = this.pending.get(approvalId)?.remote?.notice
    if (!notice || notice.requestId !== requestId) {
      logger.warn('approval.answer_ignored', {
        requestId,
        approvalId,
        source: 'remote',
        code: notice ? 'REQUEST_MISMATCH' : 'NOT_PENDING',
      })
      return false
    }
    return this.answer(approvalId, approved, 'remote')
  }

  /** 完成指定审批并清理计时器；无错误码表示批准，返回值表明任务是否仍在队列。 */
  private complete(id: string, errorCode?: ApprovalErrorCode): boolean {
    const approval = this.pending.get(id)
    if (!approval) return false
    const approved = errorCode === undefined
    this.pending.delete(id)
    clearTimeout(approval.timeout)
    logger.info('approval.completed', {
      requestId: approval.requestId,
      approvalId: id,
      workspaceId: approval.workspaceId,
      workspaceName: approval.workspaceName,
      path: approval.path,
      approved,
      code: errorCode,
      pendingCount: this.pending.size,
      durationMs: Date.now() - approval.createdAt,
    })
    this.notify()
    approval.resolve({
      approved,
      errorCode,
      requestHash: approval.requestHash,
      resourceHash: approved ? approval.resourceHash : undefined,
    })
    approval.remote?.send({
      kind: 'approval-closed',
      requestId: approval.remote.notice.requestId,
      approvalId: id,
      status: approved
        ? 'approved'
        : errorCode === 'APPROVAL_DENIED'
          ? 'denied'
          : errorCode === 'APPROVAL_EXPIRED'
            ? 'expired'
            : 'cancelled',
    })
    return true
  }

  /** 用户移除工作区时拒绝对应任务，防止旧授权继续生效。 */
  rejectWorkspace(workspaceId: string): void {
    for (const approval of this.pending.values()) {
      if (approval.workspaceId === workspaceId)
        this.complete(approval.id, 'WORKSPACE_PERMISSION_REVOKED')
    }
  }

  /** 设备断开时取消所有未完成的审批。 */
  cancelAll(): void {
    for (const id of this.pending.keys()) this.complete(id, 'CONNECTION_REPLACED')
  }
}
