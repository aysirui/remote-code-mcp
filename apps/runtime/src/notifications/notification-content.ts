import { isOperation, OperationDefinitions } from '@rcm/protocol'

import type { WriteApprovalInfo } from '../requests/write-approvals'

export function operationDescription(operation: string) {
  return isOperation(operation) ? OperationDefinitions[operation].summary : '工作区操作'
}

export function notificationText(value: string, max: number) {
  const safe = value.replace(/[\p{Cc}\p{Cf}]/gu, ' ')
  const chars = Array.from(safe)
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : safe
}

/** 锁屏预览仅为摘要，不承诺识别任意命令中的所有秘密；可在本机关闭。 */
function sensitive(value: string) {
  return /[\p{Cc}\p{Cf}]|(?:password|passwd|passphrase|secret|token|api[-_]?key|private[-_]?key|authorization|credential|cookie|bearer|\.env\b|\.ssh\b)|:\/\/[^\s/]+:[^\s/]+@|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\./iu.test(
    value,
  )
}

export function approvalContent(approval: WriteApprovalInfo, showDetails: boolean) {
  const title =
    'RCM · ' +
    (isOperation(approval.operation)
      ? OperationDefinitions[approval.operation].approvalTitle
      : '操作待审批')
  const description = operationDescription(approval.operation)
  let value = description
  let complete = false
  if (approval.operation === 'git.status' || approval.operation === 'command.list') {
    complete = true
  } else if (showDetails) {
    let detail = ''
    if (approval.operation === 'command.run') detail = approval.command?.text ?? ''
    else if (approval.operation.startsWith('file.') || approval.operation === 'git.add')
      detail = approval.quickApprovalText ?? approval.path
    else if (approval.operation === 'git.log' || approval.operation === 'git.diff')
      detail = approval.preview
    // 文件正文、搜索词、提交说明与本机绝对工作目录不进入系统通知。
    if (detail) {
      if (sensitive(detail)) value = description + '（可能含敏感信息，请查看详情）'
      else {
        const suffix =
          approval.operation === 'file.write' && approval.bytes > 0
            ? ' · ' + approval.bytes + ' 字节'
            : approval.operation === 'file.delete' && approval.itemCount > 0
              ? ' · 影响 ' + approval.itemCount + ' 项'
              : ''
        value = notificationText(detail + suffix, 100)
        complete = value === detail && detail === approval.quickApprovalText
      }
    }
  }
  const workspace = notificationText(approval.workspaceName, 40)
  return {
    title,
    body: workspace + '\n' + value,
    complete,
  }
}

export function eventContent(title: string, body: string) {
  return {
    title: notificationText(title.startsWith('RCM ') ? title : 'RCM · ' + title, 120),
    body: notificationText(body, 180),
  }
}
