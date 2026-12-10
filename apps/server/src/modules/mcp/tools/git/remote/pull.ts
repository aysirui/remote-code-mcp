import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitPull = {
  name: 'git_pull',
  description: McpToolDefinitions['git.pull'].description,
  inputSchema: McpToolInputs['git.pull'],
  outputSchema: McpToolOutputs['git.pull'],
  readOnly: McpToolDefinitions['git.pull'].readOnly,
  execute({ workspaceId, ...payload }, { rpc, userId, clientId }) {
    return rpc.execute(userId, clientId, workspaceId, 'git.pull', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.pull'], unknown>
