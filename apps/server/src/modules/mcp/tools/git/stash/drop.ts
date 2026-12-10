import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitStashDrop = {
  name: 'git_stash_drop',
  description: McpToolDefinitions['git.stash_drop'].description,
  inputSchema: McpToolInputs['git.stash_drop'],
  outputSchema: McpToolOutputs['git.stash_drop'],
  readOnly: McpToolDefinitions['git.stash_drop'].readOnly,
  execute({ workspaceId, ...payload }, { hub, userId, clientId }) {
    return hub.execute(userId, clientId, workspaceId, 'git.stash_drop', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.stash_drop'], unknown>
