import { z } from 'zod'

import { runtimeSettingDefinitions } from '../../../settings.js'
import { workspaceId } from '../../workspace-id.js'

/** git.add 的设备 RPC 输入和原始结果契约。 */
const gitAddInput = z.object({
  paths: z
    .array(z.string().min(1).max(500))
    .min(1)
    .max(runtimeSettingDefinitions.gitAddMaxFiles.max)
    .describe('待暂存的普通文件相对路径列表，支持已删除的跟踪文件，最大数量由工作区配置限制'),
})
const gitAddOutput = z.object({
  staged: z.array(z.string()).describe('已暂存文件的工作区相对路径列表'),
  output: z.string().describe('Git 暂存操作的输出文本'),
})

/** 该业务子领域的设备 RPC 与公开 MCP 契约就近定义。 */
export const GitStagingContracts = {
  'git.add': {
    input: gitAddInput,
    output: gitAddOutput,
    mcpInput: gitAddInput.extend({ workspaceId }),
    mcpOutput: gitAddOutput,
  },
} as const
