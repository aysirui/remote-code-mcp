import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitCherryPick = {
  name: 'git_cherry_pick',
  description: McpToolDefinitions['git.cherry_pick'].description,
  inputSchema: McpToolInputs['git.cherry_pick'],
  outputSchema: McpToolOutputs['git.cherry_pick'],
  readOnly: McpToolDefinitions['git.cherry_pick'].readOnly,
  execute({ workspaceId, ...payload }, { rpc, userId, clientId }) {
    return rpc.execute(userId, clientId, workspaceId, 'git.cherry_pick', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.cherry_pick'], unknown>
