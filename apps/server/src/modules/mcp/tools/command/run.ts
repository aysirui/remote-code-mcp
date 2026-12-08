import { McpToolInputs, McpToolOutputs, ToolInputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../register'

/** command_run 的工具契约，区分登记命令和临时程序。 */
export const commandRun = {
  name: 'command_run',
  description:
    '在已授权工作区运行登记命令或临时程序，遵循 Runtime 本地审批及安全规则。成功和已记录的命令失败结果包含 requestId，供本轮最终验收结束后通过 command_report_verification 汇总',
  inputSchema: McpToolInputs['command.run'],
  outputSchema: McpToolOutputs['command.run'],
  readOnly: false,
  execute({ workspaceId, ...payload }, { hub, userId, clientId }) {
    // 校验两种命令参数的互斥关系，并补齐临时命令的默认参数。
    return hub.execute(
      userId,
      clientId,
      workspaceId,
      'command.run',
      ToolInputs['command.run'].parse(payload),
    )
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['command.run'], unknown>
