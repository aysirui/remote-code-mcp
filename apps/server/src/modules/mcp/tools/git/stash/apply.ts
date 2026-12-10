import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitStashApply = {
  name: 'git_stash_apply',
  description: McpToolDefinitions['git.stash_apply'].description,
  inputSchema: McpToolInputs['git.stash_apply'],
  outputSchema: McpToolOutputs['git.stash_apply'],
  readOnly: McpToolDefinitions['git.stash_apply'].readOnly,
  execute({ workspaceId, ...payload }, { rpc, userId, clientId }) {
    return rpc.execute(userId, clientId, workspaceId, 'git.stash_apply', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.stash_apply'], unknown>
