import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitStashList = {
  name: 'git_stash_list',
  description: McpToolDefinitions['git.stash_list'].description,
  inputSchema: McpToolInputs['git.stash_list'],
  outputSchema: McpToolOutputs['git.stash_list'],
  readOnly: McpToolDefinitions['git.stash_list'].readOnly,
  execute({ workspaceId, ...payload }, { rpc, userId, clientId }) {
    return rpc.execute(userId, clientId, workspaceId, 'git.stash_list', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.stash_list'], unknown>
