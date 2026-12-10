import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../register'

/** 任务结果通知不是命令执行或任务调度，不需要 Runtime RPC。 */
export const taskReportResult = {
  name: 'task_report_result',
  description: McpToolDefinitions['task.report_result'].description,
  inputSchema: McpToolInputs['task.report_result'],
  outputSchema: McpToolOutputs['task.report_result'],
  readOnly: McpToolDefinitions['task.report_result'].readOnly,
  execute(report, { taskResults, userId, clientId }) {
    return taskResults.report(userId, clientId, report)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['task.report_result'], unknown>
