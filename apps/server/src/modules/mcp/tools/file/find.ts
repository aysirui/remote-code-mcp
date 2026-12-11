import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../register'

/** 按名称递归查询授权工作区内的文件及目录，不读取正文。 */
export const fileFind = {
  name: 'file_find',
  description: McpToolDefinitions['file.find'].description,
  inputSchema: McpToolInputs['file.find'],
  outputSchema: McpToolOutputs['file.find'],
  readOnly: McpToolDefinitions['file.find'].readOnly,
  execute({ workspaceId, ...payload }, { rpc, userId, clientId }) {
    return rpc.execute(userId, clientId, workspaceId, 'file.find', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['file.find'], unknown>
