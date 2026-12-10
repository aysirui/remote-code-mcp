import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitRevert = {
  name: 'git_revert',
  description: McpToolDefinitions['git.revert'].description,
  inputSchema: McpToolInputs['git.revert'],
  outputSchema: McpToolOutputs['git.revert'],
  readOnly: McpToolDefinitions['git.revert'].readOnly,
  execute({ workspaceId, ...payload }, { rpc, userId, clientId }) {
    return rpc.execute(userId, clientId, workspaceId, 'git.revert', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.revert'], unknown>
