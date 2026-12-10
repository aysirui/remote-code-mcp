import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitBranchCreate = {
  name: 'git_branch_create',
  description: McpToolDefinitions['git.branch_create'].description,
  inputSchema: McpToolInputs['git.branch_create'],
  outputSchema: McpToolOutputs['git.branch_create'],
  readOnly: McpToolDefinitions['git.branch_create'].readOnly,
  execute({ workspaceId, ...payload }, { hub, userId, clientId }) {
    return hub.execute(userId, clientId, workspaceId, 'git.branch_create', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.branch_create'], unknown>
