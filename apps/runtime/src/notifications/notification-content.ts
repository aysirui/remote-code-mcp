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

/** 原生审批通知复用审批队列中的真实命令和原因，而不是 RPC 操作标识。 */
export function approvalContent(approval: WriteApprovalInfo, showDetails: boolean) {
  const riskTitle =
    approval.operation === 'command.run'
      ? approval.command?.reason?.startsWith('高风险：')
        ? '高风险命令审批'
        : undefined
      : undefined
  const title =
    'RCM · ' +
    (riskTitle ??
      (isOperation(approval.operation)
        ? OperationDefinitions[approval.operation].approvalTitle
        : '操作待审批'))
  const description = operationDescription(approval.operation)
  const workspace = notificationText(approval.workspaceName, 40)
  const lines = ['工作区：' + workspace]
  let complete = false
  let identifiable = false

  if (approval.operation === 'git.status' || approval.operation === 'command.list') {
    lines.push('操作：' + description)
    complete = true
    identifiable = true
  } else if (!showDetails) {
    lines.push('操作：' + description, '审批详情已隐藏，请查看后决定')
  } else if (approval.operation === 'git.push' || approval.operation === 'git.pull') {
    lines.push('操作：' + description)
    const details = approval.externalDetails?.split('\n') ?? []
    const fields = details.filter((line) => /^(?:远程仓库|目标仓库|分支|提交)：/.test(line))
    if (fields.length && !fields.some(sensitive)) {
      lines.push(...fields.map((field) => notificationText(field, 100)))
      identifiable = fields.every((field) => notificationText(field, 100) === field)
    } else lines.push('请查看目标仓库及分支后审批')
    // 远程同步影响提交历史，仍须进入完整审批页，不开放快捷批准。
    lines.push('请核对完整操作后审批')
  } else {
    let detail = ''
    const isCommand = approval.operation === 'command.run'
    if (isCommand) detail = approval.command?.text ?? ''
    else if (approval.operation.startsWith('file.') || approval.operation === 'git.add')
      detail = approval.quickApprovalText ?? approval.path
    else if (approval.operation === 'git.log' || approval.operation === 'git.diff')
      detail = approval.preview
    // 文件正文、搜索词、提交说明与本机绝对工作目录不进入系统通知。
    if (!detail) lines.push('操作：' + description, '请查看具体操作后审批')
    else if (sensitive(detail)) lines.push('操作：' + description, '可能含敏感信息，请查看后审批')
    else {
      const suffix =
        approval.operation === 'file.write' && approval.bytes > 0
          ? ' · ' + approval.bytes + ' 字节'
          : approval.operation === 'file.delete' && approval.itemCount > 0
            ? ' · 影响 ' + approval.itemCount + ' 项'
            : ''
      const full = detail + suffix
      const display = notificationText(full, 100)
      lines.push((isCommand ? '命令：' : '操作：' + description + ' · ') + display)
      identifiable = display === full && workspace === approval.workspaceName
      complete = identifiable && detail === approval.quickApprovalText && !suffix
      if (!identifiable) lines.push('内容过长，请查看完整详情后审批')
    }
    if (isCommand) {
      const command = approval.command
      const reason = command?.reason ?? ''
      const directory = command?.directoryLabel ?? ''
      const visibleReason = reason && !sensitive(reason) ? notificationText(reason, 100) : ''
      const visibleDirectory =
        directory && !sensitive(directory) ? notificationText(directory, 60) : ''
      lines.push('审批原因：' + (visibleReason || '请在审批详情中查看'))
      if (command) {
        lines.push('工作目录：' + (visibleDirectory || '请查看详情'))
        if (!command.registered) lines.push('授权范围：仅本次，不登记')
      }
      // 命令、工作目录、风险原因及授权范围均完整时才可能直接批准，避免只凭截断摘要确认高风险操作。
      complete =
        complete &&
        Boolean(reason && directory && visibleReason === reason && visibleDirectory === directory)
    }
  }
  const body = lines.join('\n')
  return { title, body, complete: complete && Array.from(body).length <= 180, identifiable }
}

export function eventContent(title: string, body: string) {
  // 保留业务字段换行，同时限制锁屏通知的总长度。
  const chars = Array.from(
    body
      .split(/\r?\n/)
      .map((line) => notificationText(line, 180))
      .join('\n'),
  )
  return {
    title: notificationText(title.startsWith('RCM ') ? title : 'RCM · ' + title, 120),
    body: chars.length > 180 ? chars.slice(0, 179).join('') + '…' : chars.join(''),
  }
}
