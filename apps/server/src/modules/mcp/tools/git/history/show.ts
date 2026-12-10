import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitShow = {
  name: 'git_show',
  description: McpToolDefinitions['git.show'].description,
  inputSchema: McpToolInputs['git.show'],
  outputSchema: McpToolOutputs['git.show'],
  readOnly: McpToolDefinitions['git.show'].readOnly,
  execute({ workspaceId, ...payload }, { hub, userId, clientId }) {
    return hub.execute(userId, clientId, workspaceId, 'git.show', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.show'], unknown>
