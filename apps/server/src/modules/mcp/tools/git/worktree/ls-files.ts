import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitLsFiles = {
  name: 'git_ls_files',
  description: McpToolDefinitions['git.ls_files'].description,
  inputSchema: McpToolInputs['git.ls_files'],
  outputSchema: McpToolOutputs['git.ls_files'],
  readOnly: McpToolDefinitions['git.ls_files'].readOnly,
  execute({ workspaceId, ...payload }, { rpc, userId, clientId }) {
    return rpc.execute(userId, clientId, workspaceId, 'git.ls_files', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.ls_files'], unknown>
