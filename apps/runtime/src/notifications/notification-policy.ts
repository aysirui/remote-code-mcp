import type { WriteApprovalInfo } from '../requests/write-approvals'

import type { NotificationAction } from './providers/types'

/** 系统通知可能显示在锁屏：默认只展示摘要，快捷批准仅开放参数完整、低风险的操作。 */
export function approvalMessage(approval: WriteApprovalInfo, quickApproval: boolean) {
  const name = approval.workspaceName
  const simple =
    /^[\p{L}\p{N} ._()-]{1,40}$/u.test(name) &&
    !approval.truncated &&
    name.length + (approval.quickApprovalText?.length ?? approval.operation.length) <= 65 &&
    (approval.operation === 'git.status' ||
      approval.operation === 'command.list' ||
      Boolean(approval.quickApprovalText))
  const actions: NotificationAction[] =
    quickApproval && simple
      ? ['批准', '拒绝', '查看详情']
      : quickApproval
        ? ['拒绝', '查看详情']
        : ['查看详情']
  const detail =
    quickApproval && simple && approval.quickApprovalText
      ? approval.quickApprovalText
      : approval.operation
  return {
    body: `${name.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 60)} · ${detail}\n请在有效期内确认。`,
    actions,
  }
}
