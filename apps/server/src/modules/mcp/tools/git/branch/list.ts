import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitBranchList = {
  name: 'git_branch_list',
  description: McpToolDefinitions['git.branch_list'].description,
  inputSchema: McpToolInputs['git.branch_list'],
  outputSchema: McpToolOutputs['git.branch_list'],
  readOnly: McpToolDefinitions['git.branch_list'].readOnly,
  execute({ workspaceId, ...payload }, { rpc, userId, clientId }) {
    return rpc.execute(userId, clientId, workspaceId, 'git.branch_list', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.branch_list'], unknown>
