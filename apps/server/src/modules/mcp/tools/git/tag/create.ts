import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitTagCreate = {
  name: 'git_tag_create',
  description: McpToolDefinitions['git.tag_create'].description,
  inputSchema: McpToolInputs['git.tag_create'],
  outputSchema: McpToolOutputs['git.tag_create'],
  readOnly: McpToolDefinitions['git.tag_create'].readOnly,
  execute({ workspaceId, ...payload }, { hub, userId, clientId }) {
    return hub.execute(userId, clientId, workspaceId, 'git.tag_create', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.tag_create'], unknown>
