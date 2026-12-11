import { z } from 'zod'

import { workspaceId } from '../../workspace-id.js'
import { gitName, gitRemoteName } from '../schema.js'

/** git.pull 的设备 RPC 输入和原始结果契约。 */
const gitPullInput = z.object({ remote: gitRemoteName.default('origin'), branch: gitName }).strict()
const gitPullOutput = z.object({
  remote: z.string(),
  branch: z.string().describe('分支名称'),
  hash: z.string().describe('完整 Git 对象 ID'),
})

/** git.push 的设备 RPC 输入和原始结果契约。 */
const gitPushInput = z.object({ remote: gitRemoteName.default('origin'), branch: gitName }).strict()
const gitPushOutput = z.object({
  remote: z.string(),
  branch: z.string().describe('分支名称'),
  hash: z.string().describe('完整 Git 对象 ID'),
})

/** 该业务子领域的设备 RPC 与公开 MCP 契约就近定义。 */
export const GitRemoteContracts = {
  'git.pull': {
    input: gitPullInput,
    output: gitPullOutput,
    mcpInput: gitPullInput.extend({ workspaceId }),
    mcpOutput: gitPullOutput,
  },
  'git.push': {
    input: gitPushInput,
    output: gitPushOutput,
    mcpInput: gitPushInput.extend({ workspaceId }),
    mcpOutput: gitPushOutput,
  },
} as const
