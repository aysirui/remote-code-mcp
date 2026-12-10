import type { CommandExecutionInfo } from '@rcm/protocol'

export type CommandResultNotice = {
  requestId: string
  deviceName: string
  workspaceName: string
  commandText?: string
  safetyReason?: string
  status: 'success' | 'failed' | 'blocked'
  errorCode?: string
  exitCode?: number | null
  durationMs?: number
  mode?: CommandExecutionInfo['mode']
}

export function renderCommandResult(notice: CommandResultNotice) {
  const clean = (value: string) => value.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim()
  const title =
    notice.status === 'blocked'
      ? 'RCM 安全拦截'
      : notice.status === 'success'
        ? 'RCM 命令执行成功'
        : 'RCM 命令执行失败'
  const modes = {
    builtin: '系统内置命令 · 自动执行',
    custom: '自定义命令 · 自动执行',
    automatic: '完全允许 · 自动执行',
    approved: '人工审批',
  }
  // 与审批通知保持相同的显示安全边界；超长或含方向控制字符时引导本机查看。
  const commandText = notice.commandText
  const visibleCommand =
    commandText &&
    commandText.length <= 2600 &&
    !/[\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u.test(commandText)
      ? commandText
      : '请在 Runtime 查看完整命令'
  const body = [
    `请求编号：${notice.requestId.slice(0, 8)}`,
    `设备：${clean(notice.deviceName)}`,
    `工作区：${clean(notice.workspaceName)}`,
    ...(notice.safetyReason ? [`拦截原因：${clean(notice.safetyReason)}`] : []),
    `完整命令：${visibleCommand}`,
    `执行方式：${notice.status === 'blocked' ? '未执行' : notice.mode ? modes[notice.mode] : '已执行'}`,
    ...(notice.durationMs === undefined ? [] : [`执行耗时：${notice.durationMs} ms`]),
    ...(notice.exitCode === undefined ? [] : [`退出码：${notice.exitCode ?? '无'}`]),
    ...(notice.errorCode ? [`错误：${notice.errorCode}`] : []),
  ].join('\n')
  return { title, body }
}
