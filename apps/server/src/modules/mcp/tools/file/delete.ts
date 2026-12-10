import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../register'

/** 删除已授权工作区内的文件或目录；递归删除需设置 recursive，并遵循本机审批策略。 */
export const fileDelete = {
  name: 'file_delete',
  description: McpToolDefinitions['file.delete'].description,
  inputSchema: McpToolInputs['file.delete'],
  outputSchema: McpToolOutputs['file.delete'],
  readOnly: McpToolDefinitions['file.delete'].readOnly,
  execute({ workspaceId, ...payload }, { rpc, userId, clientId }) {
    return rpc.execute(userId, clientId, workspaceId, 'file.delete', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['file.delete'], unknown>
