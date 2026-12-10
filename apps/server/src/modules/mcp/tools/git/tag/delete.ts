import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitTagDelete = {
  name: 'git_tag_delete',
  description: McpToolDefinitions['git.tag_delete'].description,
  inputSchema: McpToolInputs['git.tag_delete'],
  outputSchema: McpToolOutputs['git.tag_delete'],
  readOnly: McpToolDefinitions['git.tag_delete'].readOnly,
  execute({ workspaceId, ...payload }, { hub, userId, clientId }) {
    return hub.execute(userId, clientId, workspaceId, 'git.tag_delete', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.tag_delete'], unknown>
