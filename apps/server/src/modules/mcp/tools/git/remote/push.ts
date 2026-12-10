import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitPush = {
  name: 'git_push',
  description: McpToolDefinitions['git.push'].description,
  inputSchema: McpToolInputs['git.push'],
  outputSchema: McpToolOutputs['git.push'],
  readOnly: McpToolDefinitions['git.push'].readOnly,
  execute({ workspaceId, ...payload }, { rpc, userId, clientId }) {
    return rpc.execute(userId, clientId, workspaceId, 'git.push', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.push'], unknown>
