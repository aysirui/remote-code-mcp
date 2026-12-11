import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../register'

/** 复制授权工作区内的普通文件，Server 和 Runtime 同时检查读取与写入权限。 */
export const fileCopy = {
  name: 'file_copy',
  description: McpToolDefinitions['file.copy'].description,
  inputSchema: McpToolInputs['file.copy'],
  outputSchema: McpToolOutputs['file.copy'],
  readOnly: McpToolDefinitions['file.copy'].readOnly,
  execute({ workspaceId, ...payload }, { rpc, userId, clientId }) {
    return rpc.execute(userId, clientId, workspaceId, 'file.copy', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['file.copy'], unknown>
