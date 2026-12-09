import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'

import {
  type ApprovalEvent,
  type ApprovalNotice,
  formatApprovalCommand,
  RPC_APPROVAL_TIMEOUT_MS,
  type RpcRequest,
  ToolInputs,
} from '@rcm/protocol'

import { logger } from '../logger'
import { commandDecision, commandFingerprint } from '../operations/command/command-policy'
import { inspectDeleteTarget } from '../operations/file/file-operations'
import { gitApprovalContext } from '../operations/git/git-operations'
import { assertSafeRelativePath, resolveSafe } from '../workspace/path-safety'
import type { LocalWorkspace } from '../workspace/state'

import { fileApprovalFingerprint } from './approval-verification'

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
  truncated: boolean
  /** 目录删除影响条目数；可包含在通知摘要中。 */
  itemCount: number
  /** 仅低风险且可完整展示的审批允许本机快捷批准。 */
  quickApprovalText?: string
  /** 命令审批展示实际命令与授权范围；通知用「工作区根目录」代替本机工作目录。 */
  command?: {
    /** 按原顺序展示的程序和完整参数。 */
    text: string
    /** 本机实际执行目录。 */
    cwd: string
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
    let pathLabel = ''
    let preview = ''
    let bytes = 0
    let previewTruncated = false
    let itemCount = 0
    let command: WriteApprovalInfo['command']
    let resourceHash: string | undefined
    let externalDetails = ''
    let quickApprovalText: string | undefined
    if (req.operation === 'file.write') {
      const payload = ToolInputs['file.write'].parse(req.payload)
      pathLabel = payload.path
      // 只有审批通过后才开始消费文件流；附件以实际收到的大小为准。
      if (payload.encoding === 'stream') {
        bytes = payload.size ?? 0
        preview = payload.size === undefined ? '保存附件（受工作区传输大小限制）' : '写入二进制文件'
        externalDetails =
          payload.size === undefined
            ? `路径：${payload.path}\n${preview}`
            : `路径：${payload.path}\n写入大小：${bytes} 字节（二进制）`
      } else {
        const content = payload.content!
        bytes = Buffer.byteLength(content, 'utf8')
        preview = content.slice(0, 2000)
        previewTruncated = content.length > 2000
        externalDetails = `路径：${payload.path}\n写入大小：${bytes} 字节（正文仅本机可见）`
      }
    } else if (req.operation === 'file.mkdir') {
      const payload = ToolInputs['file.mkdir'].parse(req.payload)
      pathLabel = payload.path
      preview = '创建目录' + (payload.recursive ? '（含父目录）' : '')
      externalDetails = `路径：${payload.path}\n${preview}`
    } else if (req.operation === 'file.move') {
      const payload = ToolInputs['file.move'].parse(req.payload)
      resourceHash = await fileApprovalFingerprint(workspace, payload.from)
      pathLabel = payload.from + ' → ' + payload.to
      preview = '移动或重命名本地文件/目录，不覆盖目标'
      externalDetails = `源路径：${payload.from}\n目标路径：${payload.to}\n${preview}`
    } else if (req.operation === 'file.delete') {
      const payload = ToolInputs['file.delete'].parse(req.payload)
      assertSafeRelativePath(payload.path)
      pathLabel = payload.path
      const target = await resolveSafe(workspace, payload.path)
      const snapshot = await inspectDeleteTarget(target, req.settings)
      itemCount = snapshot.entryCount
      resourceHash = snapshot.fingerprint
      preview = payload.recursive
        ? `递归删除目录（影响 ${itemCount} 个目录项，不可撤销）`
        : '删除文件或空目录（不可撤销）'
      externalDetails = `路径：${payload.path}\n${preview}\n影响项数：${itemCount}`
    } else if (req.operation === 'command.run') {
      const decision = commandDecision(workspace, req.payload)
      const { command: selected, registered, risk } = decision
      resourceHash = commandFingerprint(decision)
      const text = formatApprovalCommand(selected.executable, selected.args)
      const reason =
        risk.level === 'normal'
          ? '工作区策略要求人工确认'
          : `${risk.level === 'high' ? '高风险' : '风险不确定'}：${risk.reason}（${risk.ruleId}）`
      const cwd = decision.target.cwd ?? workspace.root
      command = { text, cwd, registered, reason }
      // 仅根目录、普通风险、短小且无歧义的完整命令可快捷批准；复杂命令进入详情。
      if (
        risk.level === 'normal' &&
        cwd === workspace.root &&
        /^[A-Za-z0-9_./ -]{1,60}$/.test(text)
      )
        quickApprovalText = text
      // 等待用户审批时展示实际执行的命令；执行审计仍在执行链路单独脱敏。
      externalDetails = [
        `完整命令：${text}`,
        cwd === workspace.root
          ? '工作目录：工作区根目录'
          : '工作目录：工作区内 ' + path.relative(workspace.root, cwd).split(path.sep).join('/'),
        ...(!registered ? ['授权范围：仅本次，不会登记到命令列表。'] : []),
        `审批原因：${reason}`,
      ].join('\n')
    } else if (req.operation === 'file.list') {
      const payload = ToolInputs['file.list'].parse(req.payload)
      resourceHash = await fileApprovalFingerprint(workspace, payload.path)
      pathLabel = payload.path
      preview = '读取目录清单'
      externalDetails = `路径：${payload.path}\n${preview}`
    } else if (req.operation === 'file.stat') {
      const payload = ToolInputs['file.stat'].parse(req.payload)
      resourceHash = await fileApprovalFingerprint(workspace, payload.path, true)
      pathLabel = payload.path
      preview = '读取文件属性'
      externalDetails = `路径：${payload.path}\n${preview}`
    } else if (req.operation === 'file.read') {
      const payload = ToolInputs['file.read'].parse(req.payload)
      resourceHash = await fileApprovalFingerprint(workspace, payload.path)
      pathLabel = payload.path
      preview = payload.mediaPreview ? '预览文件内容' : '读取文件内容'
      externalDetails = `路径：${payload.path}\n${preview}`
    } else if (req.operation === 'file.search') {
      const payload = ToolInputs['file.search'].parse(req.payload)
      resourceHash = await fileApprovalFingerprint(workspace, payload.path)
      pathLabel = payload.path
      preview = '在工作区内搜索文本：' + payload.query
      externalDetails = `路径：${payload.path}\n搜索词仅本机可见。`
    } else if (req.operation === 'git.status') {
      pathLabel = 'Git 工作区'
      preview = '读取 Git 工作区状态'
    } else if (req.operation === 'git.log') {
      const payload = ToolInputs['git.log'].parse(req.payload)
      pathLabel = 'Git 提交历史'
      preview = '读取最近 ' + payload.limit + ' 条提交记录'
      externalDetails = preview
    } else if (req.operation === 'git.diff') {
      const payload = ToolInputs['git.diff'].parse(req.payload)
      pathLabel = 'Git 工作区 Diff'
      const mode = { unstaged: '未暂存', staged: '已暂存', all: '全部' }[payload.mode]
      preview = `读取${mode}变更差异${payload.paths ? '（' + payload.paths.length + ' 个指定文件）' : ''}`
      externalDetails = preview
    } else if (req.operation === 'git.add' || req.operation === 'git.commit') {
      const context = await gitApprovalContext(workspace, req.operation, req.payload, req.settings)
      pathLabel = context.path
      preview = context.preview
      resourceHash = context.fingerprint
      if (req.operation === 'git.add') {
        const paths = ToolInputs['git.add'].parse(req.payload).paths
        externalDetails = '路径：' + paths.join('、')
        if (paths.length === 1 && /^[A-Za-z0-9_./-]{1,45}$/.test(paths[0]))
          quickApprovalText = 'git add -- ' + paths[0]
      } else externalDetails = '暂存文件：' + context.path + '\n提交说明仅本机可见。'
    } else if (req.operation === 'command.list') {
      ToolInputs['command.list'].parse(req.payload)
      pathLabel = '本地命令注册表'
      preview = '列出已登记的固定命令'
    } else throw Error('UNSUPPORTED_APPROVAL_OPERATION')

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
    const waitMs =
      req.operation === 'command.run'
        ? (req.settings?.approvalTimeoutMs ?? WRITE_APPROVAL_TIMEOUT_MS)
        : Math.min(
            req.settings?.approvalTimeoutMs ?? WRITE_APPROVAL_TIMEOUT_MS,
            Math.max(0, req.deadlineAt - createdAt - 1000),
          )
    const expiresAt = createdAt + waitMs
    const safeToDisplay = !/[\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u.test(
      workspace.name + externalDetails,
    )
    const source = [
      `工作区：${workspace.name.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim() || '未命名工作区'}`,
      `操作：${req.operation}`,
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
