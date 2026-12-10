import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../register'

/** workspace_list 返回当前用户的工作区和授权状态，省略 Runtime 本地路径。 */
export const workspaceList = {
  name: 'workspace_list',
  description: McpToolDefinitions['workspace_list'].description,
  readOnly: McpToolDefinitions['workspace_list'].readOnly,
  inputSchema: McpToolInputs.workspace_list,
  outputSchema: McpToolOutputs.workspace_list,
  async execute(_args, { deviceQuery, userId }) {
    return deviceQuery.listWorkspaces(userId)
  },
} satisfies McpToolDefinition<typeof McpToolInputs.workspace_list, unknown>
