import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitMerge = {
  name: 'git_merge',
  description: McpToolDefinitions['git.merge'].description,
  inputSchema: McpToolInputs['git.merge'],
  outputSchema: McpToolOutputs['git.merge'],
  readOnly: McpToolDefinitions['git.merge'].readOnly,
  execute({ workspaceId, ...payload }, { hub, userId, clientId }) {
    return hub.execute(userId, clientId, workspaceId, 'git.merge', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.merge'], unknown>
