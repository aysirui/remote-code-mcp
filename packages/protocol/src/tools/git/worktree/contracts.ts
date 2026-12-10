import { z } from 'zod'

import { runtimeSettingDefinitions } from '../../../settings.js'
import { workspaceId } from '../../workspace-id.js'
import { gitListLimit, gitListResult, gitPath, gitPattern } from '../schema.js'

/** git.status 的设备 RPC 输入和原始结果契约。 */
const gitStatusInput = z.object({})
const gitStatusOutput = z.string().describe('Git 工作区状态文本')

/** git.diff 的设备 RPC 输入和原始结果契约。 */
const gitDiffInput = z.object({
  mode: z
    .enum(['unstaged', 'staged', 'all'])
    .default('unstaged')
    .describe('差异范围：未暂存、已暂存或相对于 HEAD 的全部跟踪文件差异'),
  paths: z
    .array(z.string().min(1).max(500))
    .min(1)
    .max(runtimeSettingDefinitions.gitDiffMaxFiles.max)
    .optional()
    .describe('指定工作区相对文件路径，不接受目录通配符；省略时检查整个仓库'),
})
const gitDiffOutput = z.object({
  diff: z.string().describe('已安全读取的差异正文'),
  mode: z.enum(['unstaged', 'staged', 'all']).describe('实际读取的差异范围'),
  complete: z.boolean().describe('结果是否完整；存在跳过或截断时为 false'),
  truncated: z.boolean().describe('是否达到差异输出上限'),
  fileCount: z.number().int().nonnegative().describe('已返回差异的文件数'),
  skippedFileCount: z
    .number()
    .int()
    .nonnegative()
    .describe('因安全限制排除的候选文件数，可能包含未修改文件'),
  warnings: z
    .array(
      z.object({
        path: z
          .string()
          .describe('工作区相对文件路径')
          .optional()
          .describe('允许公开的工作区相对路径；敏感路径省略'),
        code: z.string().describe('跳过或截断原因代码'),
      }),
    )
    .describe('安全筛选或输出限制提示'),
})

/** git.ls_files 的设备 RPC 输入和原始结果契约。 */
const gitLsFilesInput = z
  .object({
    path: gitPath.default('.'),
    patterns: z
      .array(gitPattern)
      .max(20)
      .optional()
      .describe('文件匹配模式，最多 20 项；省略时查询指定目录范围'),
    mode: z
      .enum(['tracked', 'untracked', 'modified', 'deleted'])
      .default('tracked')
      .describe('文件状态：已跟踪、未跟踪、已修改或已删除，默认已跟踪'),
    limit: gitListLimit,
  })
  .strict()
const gitLsFilesOutput = gitListResult.extend({
  files: z.array(z.string()).describe('允许公开的工作区相对文件路径列表'),
  fileCount: z.number().int().nonnegative().describe('本次返回的文件数量'),
})

/** git.restore 的设备 RPC 输入和原始结果契约。 */
const gitRestoreInput = z
  .object({
    paths: z.array(gitPath).min(1).max(100).describe('指定待恢复的普通文件路径，最多 100 项'),
    target: z
      .enum(['staged', 'worktree'])
      .default('staged')
      .describe('staged 只取消暂存；worktree 覆盖未暂存修改，默认 staged'),
  })
  .strict()
const gitRestoreOutput = z.object({
  restored: z.array(z.string()).describe('已恢复的文件路径列表'),
  target: z.enum(['staged', 'worktree']).describe('实际恢复目标：暂存区或工作树'),
})

/** 该业务子领域的设备 RPC 与公开 MCP 契约就近定义。 */
export const GitWorktreeContracts = {
  'git.status': {
    input: gitStatusInput,
    output: gitStatusOutput,
    mcpInput: gitStatusInput.extend({ workspaceId }),
    mcpOutput: z.object({ value: gitStatusOutput }),
  },
  'git.diff': {
    input: gitDiffInput,
    output: gitDiffOutput,
    mcpInput: gitDiffInput.extend({ workspaceId }),
    mcpOutput: gitDiffOutput,
  },
  'git.ls_files': {
    input: gitLsFilesInput,
    output: gitLsFilesOutput,
    mcpInput: gitLsFilesInput.extend({ workspaceId }),
    mcpOutput: gitLsFilesOutput,
  },
  'git.restore': {
    input: gitRestoreInput,
    output: gitRestoreOutput,
    mcpInput: gitRestoreInput.extend({ workspaceId }),
    mcpOutput: gitRestoreOutput,
  },
} as const
