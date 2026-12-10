import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitBranchDelete = {
  name: 'git_branch_delete',
  description: McpToolDefinitions['git.branch_delete'].description,
  inputSchema: McpToolInputs['git.branch_delete'],
  outputSchema: McpToolOutputs['git.branch_delete'],
  readOnly: McpToolDefinitions['git.branch_delete'].readOnly,
  execute({ workspaceId, ...payload }, { hub, userId, clientId }) {
    return hub.execute(userId, clientId, workspaceId, 'git.branch_delete', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.branch_delete'], unknown>
