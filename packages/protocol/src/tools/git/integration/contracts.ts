import { z } from 'zod'

import { workspaceId } from '../../workspace-id.js'
import { gitRef } from '../schema.js'

/** git.merge 的设备 RPC 输入和原始结果契约。 */
const gitMergeInput = z.object({ ref: gitRef }).strict()
const gitMergeOutput = z.object({ hash: z.string().describe('完整 Git 对象 ID') })

/** git.cherry_pick 的设备 RPC 输入和原始结果契约。 */
const gitCherryPickInput = z.object({ ref: gitRef }).strict()
const gitCherryPickOutput = z.object({ hash: z.string().describe('完整 Git 对象 ID') })

/** git.revert 的设备 RPC 输入和原始结果契约。 */
const gitRevertInput = z.object({ ref: gitRef }).strict()
const gitRevertOutput = z.object({ hash: z.string().describe('完整 Git 对象 ID') })

/** 该业务子领域的设备 RPC 与公开 MCP 契约就近定义。 */
export const GitIntegrationContracts = {
  'git.merge': {
    input: gitMergeInput,
    output: gitMergeOutput,
    mcpInput: gitMergeInput.extend({ workspaceId }),
    mcpOutput: gitMergeOutput,
  },
  'git.cherry_pick': {
    input: gitCherryPickInput,
    output: gitCherryPickOutput,
    mcpInput: gitCherryPickInput.extend({ workspaceId }),
    mcpOutput: gitCherryPickOutput,
  },
  'git.revert': {
    input: gitRevertInput,
    output: gitRevertOutput,
    mcpInput: gitRevertInput.extend({ workspaceId }),
    mcpOutput: gitRevertOutput,
  },
} as const
