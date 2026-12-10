import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitGrep = {
  name: 'git_grep',
  description: McpToolDefinitions['git.grep'].description,
  inputSchema: McpToolInputs['git.grep'],
  outputSchema: McpToolOutputs['git.grep'],
  readOnly: McpToolDefinitions['git.grep'].readOnly,
  execute({ workspaceId, ...payload }, { hub, userId, clientId }) {
    return hub.execute(userId, clientId, workspaceId, 'git.grep', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.grep'], unknown>
