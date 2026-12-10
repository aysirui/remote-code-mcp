import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitRevParse = {
  name: 'git_rev_parse',
  description: McpToolDefinitions['git.rev_parse'].description,
  inputSchema: McpToolInputs['git.rev_parse'],
  outputSchema: McpToolOutputs['git.rev_parse'],
  readOnly: McpToolDefinitions['git.rev_parse'].readOnly,
  execute({ workspaceId, ...payload }, { hub, userId, clientId }) {
    return hub.execute(userId, clientId, workspaceId, 'git.rev_parse', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.rev_parse'], unknown>
