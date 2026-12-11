import type { WriteApprovalInfo } from '../requests/write-approvals'

import { approvalContent } from './notification-content'

/** 审批业务动作仅由 Runtime 决定。 */
export type NotificationAction = 'deny' | 'approve' | 'review'

/** 内容展示和批准权限分别判断：摘要不完整时绝不能快捷批准。 */
export function approvalMessage(
  approval: WriteApprovalInfo,
  quickApproval: boolean,
  showDetails: boolean,
) {
  const content = approvalContent(approval, showDetails)
  const simple =
    content.complete &&
    !approval.truncated &&
    (approval.operation === 'git.status' ||
      approval.operation === 'command.list' ||
      Boolean(approval.quickApprovalText))
  const actions: NotificationAction[] =
    quickApproval && simple
      ? ['deny', 'approve', 'review']
      : quickApproval && content.identifiable
        ? ['deny', 'review']
        : ['review']
  return {
    title: content.title,
    body: content.body,
    actions,
  }
}
