import type { WriteApprovalInfo } from '../requests/write-approvals'

const titles: Record<string, string> = {
  'command.run': '命令执行审批',
  'command.list': '命令查询审批',
  'file.list': '目录查询审批',
  'file.stat': '文件属性查询审批',
  'file.read': '文件读取审批',
  'file.search': '文件搜索审批',
  'file.write': '文件写入审批',
  'file.mkdir': '目录创建审批',
  'file.move': '文件移动审批',
  'file.delete': '文件删除审批',
  'git.status': 'Git 状态查询审批',
  'git.log': 'Git 历史查询审批',
  'git.diff': 'Git 差异查询审批',
  'git.add': 'Git 暂存审批',
  'git.commit': 'Git 提交审批',
}

const descriptions: Record<string, string> = {
  'command.run': '执行命令',
  'command.list': '查询已登记命令',
  'file.list': '读取目录清单',
  'file.stat': '读取文件属性',
  'file.read': '读取文件内容',
  'file.search': '搜索工作区文本',
  'file.write': '写入文件',
  'file.mkdir': '创建目录',
  'file.move': '移动或重命名文件',
  'file.delete': '删除文件或目录',
  'git.status': '查询 Git 工作区状态',
  'git.log': '查询 Git 提交历史',
  'git.diff': '查询 Git 变更差异',
  'git.add': '暂存文件',
  'git.commit': '提交暂存区变更',
}

export function operationDescription(operation: string) {
  return descriptions[operation] ?? '工作区操作'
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
  const title = 'RCM · ' + (titles[approval.operation] ?? '操作待审批')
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
    title: notificationText(title.startsWith('RCM · ') ? title : 'RCM · ' + title, 120),
    body: notificationText(body, 180),
  }
}
