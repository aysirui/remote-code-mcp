import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../register'

/** 在已授权工作区内创建目录，可选择递归创建父目录。 */
export const fileMkdir = {
  name: 'file_mkdir',
  description: McpToolDefinitions['file.mkdir'].description,
  inputSchema: McpToolInputs['file.mkdir'],
  outputSchema: McpToolOutputs['file.mkdir'],
  readOnly: McpToolDefinitions['file.mkdir'].readOnly,
  execute({ workspaceId, ...payload }, { hub, userId, clientId }) {
    return hub.execute(userId, clientId, workspaceId, 'file.mkdir', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['file.mkdir'], unknown>
