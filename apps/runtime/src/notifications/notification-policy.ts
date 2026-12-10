import type { WriteApprovalInfo } from '../requests/write-approvals'

import { approvalContent } from './notification-content'
import type { NotificationAction } from './providers/types'

/** 内容展示和批准权限分别判断：摘要不完整时绝不能快捷批准。 */
export function approvalMessage(
  approval: WriteApprovalInfo,
  quickApproval: boolean,
  showDetails: boolean,
) {
  const content = approvalContent(approval, showDetails)
  const name = approval.workspaceName
  const simple =
    content.complete &&
    /^[\p{L}\p{N} ._()-]{1,40}$/u.test(name) &&
    !approval.truncated &&
    name.length + (approval.quickApprovalText?.length ?? approval.operation.length) <= 65 &&
    (approval.operation === 'git.status' ||
      approval.operation === 'command.list' ||
      Boolean(approval.quickApprovalText))
  const actions: NotificationAction[] =
    quickApproval && simple
      ? ['拒绝', '批准', '查看详情']
      : quickApproval && content.identifiable
        ? ['拒绝', '查看并审批']
        : ['查看并审批']
  return {
    title: content.title,
    body: content.body,
    actions,
  }
}
