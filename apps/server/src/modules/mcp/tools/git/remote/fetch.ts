import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitFetch = {
  name: 'git_fetch',
  description: McpToolDefinitions['git.fetch'].description,
  inputSchema: McpToolInputs['git.fetch'],
  outputSchema: McpToolOutputs['git.fetch'],
  readOnly: McpToolDefinitions['git.fetch'].readOnly,
  execute({ workspaceId, ...payload }, { rpc, userId, clientId }) {
    return rpc.execute(userId, clientId, workspaceId, 'git.fetch', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.fetch'], unknown>
