import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitRemoteList = {
  name: 'git_remote_list',
  description: McpToolDefinitions['git.remote_list'].description,
  inputSchema: McpToolInputs['git.remote_list'],
  outputSchema: McpToolOutputs['git.remote_list'],
  readOnly: McpToolDefinitions['git.remote_list'].readOnly,
  execute({ workspaceId, ...payload }, { rpc, userId, clientId }) {
    return rpc.execute(userId, clientId, workspaceId, 'git.remote_list', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.remote_list'], unknown>
