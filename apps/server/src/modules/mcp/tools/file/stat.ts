import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../register'

/** 查询路径类型及文件原始字节数，可用于核对读取上限。 */
export const fileStat = {
  name: 'file_stat',
  description: McpToolDefinitions['file.stat'].description,
  readOnly: McpToolDefinitions['file.stat'].readOnly,
  inputSchema: McpToolInputs['file.stat'],
  outputSchema: McpToolOutputs['file.stat'],
  execute({ workspaceId, ...payload }, { hub, userId, clientId }) {
    return hub.execute(userId, clientId, workspaceId, 'file.stat', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['file.stat'], unknown>
