import { z } from 'zod'

import { workspaceId } from '../../workspace-id.js'
import { gitListLimit, gitListResult, gitStashIndex } from '../schema.js'

/** git.stash_list 的设备 RPC 输入和原始结果契约。 */
const gitStashListInput = z.object({ limit: gitListLimit }).strict()
const gitStashListOutput = gitListResult.extend({
  stashes: z.array(
    z.object({
      index: z.number().int().describe('储藏序号，最新一条为 0'),
      hash: z.string().describe('完整 Git 对象 ID'),
      subject: z.string().describe('储藏说明'),
    }),
  ),
})

/** git.stash_push 的设备 RPC 输入和原始结果契约。 */
const gitStashPushInput = z
  .object({
    message: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[^\r\n\0]+$/)
      .optional()
      .describe('储藏说明，可省略，最多 200 字符'),
  })
  .strict()
const gitStashPushOutput = z.object({ hash: z.string().describe('完整 Git 对象 ID') })

/** git.stash_apply 的设备 RPC 输入和原始结果契约。 */
const gitStashApplyInput = z.object({ index: gitStashIndex }).strict()
const gitStashApplyOutput = z.object({
  hash: z.string().describe('完整 Git 对象 ID'),
  applied: z.literal(true).describe('储藏已成功应用'),
})

/** git.stash_pop 的设备 RPC 输入和原始结果契约。 */
const gitStashPopInput = z.object({ index: gitStashIndex }).strict()
const gitStashPopOutput = z.object({
  hash: z.string().describe('完整 Git 对象 ID'),
  applied: z.literal(true).describe('储藏已成功应用'),
  dropped: z.literal(true).describe('已移除指定储藏'),
})

/** git.stash_drop 的设备 RPC 输入和原始结果契约。 */
const gitStashDropInput = z.object({ index: gitStashIndex }).strict()
const gitStashDropOutput = z.object({
  hash: z.string().describe('完整 Git 对象 ID'),
  dropped: z.literal(true).describe('已移除指定储藏'),
})

/** 该业务子领域的设备 RPC 与公开 MCP 契约就近定义。 */
export const GitStashContracts = {
  'git.stash_list': {
    input: gitStashListInput,
    output: gitStashListOutput,
    mcpInput: gitStashListInput.extend({ workspaceId }),
    mcpOutput: gitStashListOutput,
  },
  'git.stash_push': {
    input: gitStashPushInput,
    output: gitStashPushOutput,
    mcpInput: gitStashPushInput.extend({ workspaceId }),
    mcpOutput: gitStashPushOutput,
  },
  'git.stash_apply': {
    input: gitStashApplyInput,
    output: gitStashApplyOutput,
    mcpInput: gitStashApplyInput.extend({ workspaceId }),
    mcpOutput: gitStashApplyOutput,
  },
  'git.stash_pop': {
    input: gitStashPopInput,
    output: gitStashPopOutput,
    mcpInput: gitStashPopInput.extend({ workspaceId }),
    mcpOutput: gitStashPopOutput,
  },
  'git.stash_drop': {
    input: gitStashDropInput,
    output: gitStashDropOutput,
    mcpInput: gitStashDropInput.extend({ workspaceId }),
    mcpOutput: gitStashDropOutput,
  },
} as const
