import { McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../register'

/** 任务结果通知不是命令执行或任务调度，不需要 Runtime RPC。 */
export const taskReportResult = {
  name: 'task_report_result',
  description:
    '用户任务完成、部分完成、失败或明确中止时，向当前账号已绑定的 Bot 提交一次最终结果摘要。基于实际完成事项、最终验收和遗留问题报告；未执行标记 skipped，不得虚报通过。不要提交中间步骤、单次命令结果、重复通知、原始日志、源代码、凭据或敏感路径。不需要先创建任务或收集命令 requestId。',
  inputSchema: McpToolInputs['task.report_result'],
  outputSchema: McpToolOutputs['task.report_result'],
  readOnly: false,
  execute(report, { taskResults, userId, clientId }) {
    return taskResults.report(userId, clientId, report)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['task.report_result'], unknown>
