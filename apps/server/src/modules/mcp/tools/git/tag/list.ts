import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitTagList = {
  name: 'git_tag_list',
  description: McpToolDefinitions['git.tag_list'].description,
  inputSchema: McpToolInputs['git.tag_list'],
  outputSchema: McpToolOutputs['git.tag_list'],
  readOnly: McpToolDefinitions['git.tag_list'].readOnly,
  execute({ workspaceId, ...payload }, { rpc, userId, clientId }) {
    return rpc.execute(userId, clientId, workspaceId, 'git.tag_list', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.tag_list'], unknown>
