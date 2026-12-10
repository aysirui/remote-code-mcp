import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

export const gitSwitch = {
  name: 'git_switch',
  description: McpToolDefinitions['git.switch'].description,
  inputSchema: McpToolInputs['git.switch'],
  outputSchema: McpToolOutputs['git.switch'],
  readOnly: McpToolDefinitions['git.switch'].readOnly,
  execute({ workspaceId, ...payload }, { hub, userId, clientId }) {
    return hub.execute(userId, clientId, workspaceId, 'git.switch', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.switch'], unknown>
