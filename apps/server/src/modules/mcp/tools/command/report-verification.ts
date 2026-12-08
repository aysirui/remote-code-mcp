import { McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../register'

/** 显式完成一轮验收，由 Server 核对命令请求并通知当前账号绑定的机器人。 */
export const commandReportVerification = {
  name: 'command_report_verification',
  description:
    '仅在本轮最终验收结束时调用。提交同一工作区各步骤最后一次 command_run 的 requestId，包括成功和失败的步骤；中间验证和已修复的旧失败无需提交。存在失败时发送一条汇总，全部通过时静默',
  inputSchema: McpToolInputs['command.report_verification'],
  outputSchema: McpToolOutputs['command.report_verification'],
  readOnly: false,
  execute({ workspaceId, requestIds }, { hub, userId, clientId }) {
    return hub.reportCommandVerification(userId, clientId, workspaceId, requestIds)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['command.report_verification'], unknown>
