import {
  type GitCommitReceipt,
  type GitRemoteProgress,
  type Operation,
  operationLabel,
  type OperationOutcome,
  rpcErrorCategory,
} from '@rcm/protocol'

export type GitResultNotice = {
  requestId: string
  deviceName: string
  workspaceName: string
  operation: Operation
  status: OperationOutcome
  approved: boolean
  durationMs?: number
  remoteProgress?: GitRemoteProgress
  timeoutStep?: string
  safetyReason?: string
  blockedOptions?: string[]
  errorCode?: string
  message?: string
  fileCount?: number
  skippedFileCount?: number
  receipt?: GitCommitReceipt
}

export function renderGitResult(notice: GitResultNotice) {
  const clean = (value: string) => value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim()
  const result = {
    success: '成功',
    partial: '部分成功',
    blocked: '安全拦截',
    denied: '权限拒绝',
    failed:
      notice.errorCode === 'GIT_OPERATION_TIMEOUT'
        ? '操作超时'
        : rpcErrorCategory(notice.errorCode) === 'resource'
          ? '资源限制'
          : '失败',
  }[notice.status]
  const title = 'RCM Git ' + result
  const message = notice.message?.split(/\r?\n/).map(clean).join('\n')
  const body = [
    `请求编号：${notice.requestId.slice(0, 8)}`,
    `设备：${clean(notice.deviceName)}`,
    `工作区：${clean(notice.workspaceName)}`,
    `操作：${operationLabel(notice.operation)}`,
    `执行方式：${notice.status === 'blocked' || notice.status === 'denied' ? '已拒绝' : notice.approved ? '人工审批' : '自动执行'}`,
    `结果：${result}`,
    ...(notice.receipt
      ? [`分支：${clean(notice.receipt.branch)}`, `Commit Hash：${notice.receipt.hash}`]
      : []),
    ...(message ? [`提交说明：${message}`] : []),
    ...(notice.fileCount === undefined ? [] : [`文件数：${notice.fileCount}`]),
    ...(notice.skippedFileCount ? [`跳过候选文件：${notice.skippedFileCount}`] : []),
    ...(notice.status === 'partial' ? ['部分结果受安全筛选或输出限制影响，请查看工具结果。'] : []),
    ...(notice.operation === 'git.pull' &&
    notice.status !== 'success' &&
    (notice.remoteProgress === 'fetched' || notice.remoteProgress === 'merging')
      ? ['远程获取：已完成', '本地合并：未确认完成，请检查 Git 状态。']
      : []),
    ...(notice.timeoutStep ? [`超时步骤：${clean(notice.timeoutStep)}`] : []),
    ...(notice.durationMs === undefined ? [] : [`耗时：${notice.durationMs} ms`]),
    ...(notice.safetyReason ? [`拦截原因：${clean(notice.safetyReason)}`] : []),
    ...(notice.blockedOptions?.length
      ? [`拦截项：${notice.blockedOptions.map(clean).join('、')}`]
      : []),
    ...(notice.errorCode ? [`错误：${notice.errorCode}`] : []),
  ].join('\n')
  return { title, body }
}
