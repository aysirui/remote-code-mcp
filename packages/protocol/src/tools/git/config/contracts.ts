import { z } from 'zod'

import { workspaceId } from '../../workspace-id.js'

const input = z.object({}).strict()
const output = z.object({
  entries: z
    .array(
      z.object({
        key: z.string().max(160).describe('安全化配置键，敏感子节名称以 * 代替'),
        status: z.enum(['allowed', 'blocked']),
      }),
    )
    .max(200),
  total: z.number().int().nonnegative(),
  blockedCount: z.number().int().nonnegative(),
  truncated: z.boolean(),
})

export const GitConfigContracts = {
  'git.config_list': {
    input,
    output,
    mcpInput: input.extend({ workspaceId }),
    mcpOutput: output,
  },
} as const
