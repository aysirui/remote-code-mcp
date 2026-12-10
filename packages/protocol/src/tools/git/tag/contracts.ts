import { z } from 'zod'

import { workspaceId } from '../../workspace-id.js'
import { gitListLimit, gitListResult, gitName, gitRef } from '../schema.js'

/** git.tag_list 的设备 RPC 输入和原始结果契约。 */
const gitTagListInput = z.object({ limit: gitListLimit }).strict()
const gitTagListOutput = gitListResult.extend({
  tags: z.array(
    z.object({
      name: z.string().describe('标签名称'),
      hash: z.string().describe('完整 Git 对象 ID'),
    }),
  ),
})

/** git.tag_create 的设备 RPC 输入和原始结果契约。 */
const gitTagCreateInput = z.object({ name: gitName, ref: gitRef.default('HEAD') }).strict()
const gitTagCreateOutput = z.object({
  name: z.string().describe('标签名称'),
  hash: z.string().describe('完整 Git 对象 ID'),
})

/** git.tag_delete 的设备 RPC 输入和原始结果契约。 */
const gitTagDeleteInput = z.object({ name: gitName }).strict()
const gitTagDeleteOutput = z.object({
  name: z.string().describe('标签名称'),
  deleted: z.literal(true).describe('已成功删除指定引用'),
})

/** 该业务子领域的设备 RPC 与公开 MCP 契约就近定义。 */
export const GitTagContracts = {
  'git.tag_list': {
    input: gitTagListInput,
    output: gitTagListOutput,
    mcpInput: gitTagListInput.extend({ workspaceId }),
    mcpOutput: gitTagListOutput,
  },
  'git.tag_create': {
    input: gitTagCreateInput,
    output: gitTagCreateOutput,
    mcpInput: gitTagCreateInput.extend({ workspaceId }),
    mcpOutput: gitTagCreateOutput,
  },
  'git.tag_delete': {
    input: gitTagDeleteInput,
    output: gitTagDeleteOutput,
    mcpInput: gitTagDeleteInput.extend({ workspaceId }),
    mcpOutput: gitTagDeleteOutput,
  },
} as const
