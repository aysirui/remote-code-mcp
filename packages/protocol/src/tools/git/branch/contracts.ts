import { z } from 'zod'

import { workspaceId } from '../../workspace-id.js'
import { gitListLimit, gitListResult, gitName, gitRef } from '../schema.js'

/** git.branch_list 的设备 RPC 输入和原始结果契约。 */
const gitBranchListInput = z
  .object({
    scope: z
      .enum(['local', 'remote', 'all'])
      .default('local')
      .describe('分支范围：本地、远程跟踪或全部，默认本地'),
    limit: gitListLimit,
  })
  .strict()
const gitBranchListOutput = gitListResult.extend({
  branches: z.array(
    z.object({
      name: z.string().describe('分支名称'),
      hash: z.string().describe('完整 Git 对象 ID'),
      current: z.boolean().describe('是否为当前分支'),
      upstream: z.string().optional().describe('上游跟踪分支，未设置时省略'),
    }),
  ),
})

/** git.branch_create 的设备 RPC 输入和原始结果契约。 */
const gitBranchCreateInput = z.object({ name: gitName, ref: gitRef.default('HEAD') }).strict()
const gitBranchCreateOutput = z.object({
  name: z.string().describe('分支名称'),
  hash: z.string().describe('完整 Git 对象 ID'),
})

/** git.branch_delete 的设备 RPC 输入和原始结果契约。 */
const gitBranchDeleteInput = z.object({ name: gitName }).strict()
const gitBranchDeleteOutput = z.object({
  name: z.string().describe('分支名称'),
  deleted: z.literal(true).describe('已成功删除指定引用'),
})

/** git.switch 的设备 RPC 输入和原始结果契约。 */
const gitSwitchInput = z.object({ name: gitName }).strict()
const gitSwitchOutput = z.object({
  branch: z.string().describe('分支名称'),
  hash: z.string().describe('完整 Git 对象 ID'),
})

/** 该业务子领域的设备 RPC 与公开 MCP 契约就近定义。 */
export const GitBranchContracts = {
  'git.branch_list': {
    input: gitBranchListInput,
    output: gitBranchListOutput,
    mcpInput: gitBranchListInput.extend({ workspaceId }),
    mcpOutput: gitBranchListOutput,
  },
  'git.branch_create': {
    input: gitBranchCreateInput,
    output: gitBranchCreateOutput,
    mcpInput: gitBranchCreateInput.extend({ workspaceId }),
    mcpOutput: gitBranchCreateOutput,
  },
  'git.branch_delete': {
    input: gitBranchDeleteInput,
    output: gitBranchDeleteOutput,
    mcpInput: gitBranchDeleteInput.extend({ workspaceId }),
    mcpOutput: gitBranchDeleteOutput,
  },
  'git.switch': {
    input: gitSwitchInput,
    output: gitSwitchOutput,
    mcpInput: gitSwitchInput.extend({ workspaceId }),
    mcpOutput: gitSwitchOutput,
  },
} as const
