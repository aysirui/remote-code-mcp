import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitRestore = {
  name: 'git_restore',
  description: McpToolDefinitions['git.restore'].description,
  inputSchema: McpToolInputs['git.restore'],
  outputSchema: McpToolOutputs['git.restore'],
  readOnly: McpToolDefinitions['git.restore'].readOnly,
  execute({ workspaceId, ...payload }, { hub, userId, clientId }) {
    return hub.execute(userId, clientId, workspaceId, 'git.restore', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.restore'], unknown>
