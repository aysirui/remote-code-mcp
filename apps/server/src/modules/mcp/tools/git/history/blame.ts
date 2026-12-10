import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitBlame = {
  name: 'git_blame',
  description: McpToolDefinitions['git.blame'].description,
  inputSchema: McpToolInputs['git.blame'],
  outputSchema: McpToolOutputs['git.blame'],
  readOnly: McpToolDefinitions['git.blame'].readOnly,
  execute({ workspaceId, ...payload }, { rpc, userId, clientId }) {
    return rpc.execute(userId, clientId, workspaceId, 'git.blame', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.blame'], unknown>
