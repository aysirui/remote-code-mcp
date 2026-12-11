import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitConfigList = {
  name: 'git_config_list',
  description: McpToolDefinitions['git.config_list'].description,
  inputSchema: McpToolInputs['git.config_list'],
  outputSchema: McpToolOutputs['git.config_list'],
  readOnly: McpToolDefinitions['git.config_list'].readOnly,
  execute({ workspaceId, ...payload }, { rpc, userId, clientId }) {
    return rpc.execute(userId, clientId, workspaceId, 'git.config_list', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.config_list'], unknown>
