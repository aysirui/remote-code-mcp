import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitStashPush = {
  name: 'git_stash_push',
  description: McpToolDefinitions['git.stash_push'].description,
  inputSchema: McpToolInputs['git.stash_push'],
  outputSchema: McpToolOutputs['git.stash_push'],
  readOnly: McpToolDefinitions['git.stash_push'].readOnly,
  execute({ workspaceId, ...payload }, { hub, userId, clientId }) {
    return hub.execute(userId, clientId, workspaceId, 'git.stash_push', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.stash_push'], unknown>
