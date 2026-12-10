import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitStashPop = {
  name: 'git_stash_pop',
  description: McpToolDefinitions['git.stash_pop'].description,
  inputSchema: McpToolInputs['git.stash_pop'],
  outputSchema: McpToolOutputs['git.stash_pop'],
  readOnly: McpToolDefinitions['git.stash_pop'].readOnly,
  execute({ workspaceId, ...payload }, { rpc, userId, clientId }) {
    return rpc.execute(userId, clientId, workspaceId, 'git.stash_pop', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.stash_pop'], unknown>
