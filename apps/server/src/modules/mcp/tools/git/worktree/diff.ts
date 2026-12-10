import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../../register'

/** 查看已授权工作区的未暂存、已暂存或全部 Git 差异，可指定文件，返回完整性与跳过提示。 */
export const gitDiff = {
  name: 'git_diff',
  description: McpToolDefinitions['git.diff'].description,
  readOnly: McpToolDefinitions['git.diff'].readOnly,
  inputSchema: McpToolInputs['git.diff'],
  outputSchema: McpToolOutputs['git.diff'],
  execute({ workspaceId, ...payload }, { rpc, userId, clientId }) {
    return rpc.execute(userId, clientId, workspaceId, 'git.diff', payload)
  },
} satisfies McpToolDefinition<(typeof McpToolInputs)['git.diff'], unknown>
