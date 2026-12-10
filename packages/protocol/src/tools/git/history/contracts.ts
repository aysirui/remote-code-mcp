import { z } from 'zod'

import { runtimeSettingDefinitions } from '../../../settings.js'
import { workspaceId } from '../../workspace-id.js'
import { gitCommitMetadata, gitListLimit, gitListResult, gitPath, gitRef } from '../schema.js'

/** git.commit 的设备 RPC 输入和原始结果契约。 */
const gitCommitInput = z.object({
  message: z.string().trim().min(1).max(500).describe('提交说明，去除首尾空白后为 1 至 500 个字符'),
})
const gitCommitOutput = z.object({
  committed: z.array(z.string()).describe('本次提交涉及的工作区相对路径列表'),
  tree: z.string().describe('本次提交所使用的暂存区 Git 树对象 ID'),
  output: z.string().describe('Git 提交操作的输出文本'),
})

/** git.log 的设备 RPC 输入和原始结果契约。 */
const gitLogInput = z.object({
  limit: z
    .number()
    .int()
    .min(1)
    .max(runtimeSettingDefinitions.gitLogMaxEntries.max)
    .default(10)
    .describe('返回的最近提交数量，默认 10，最大值由工作区配置限制'),
})
const gitLogOutput = z.array(
  z.object({
    hash: z.string().describe('提交的短哈希'),
    date: z.string().describe('提交日期，格式为 YYYY-MM-DD'),
    author: z.string().describe('提交作者名称'),
    subject: z.string().describe('提交标题，最多 300 个字符'),
  }),
)

/** git.show 的设备 RPC 输入和原始结果契约。 */
const gitShowInput = z
  .object({
    ref: gitRef.default('HEAD'),
    paths: z.array(gitPath).min(1).max(100).optional().describe('可选的文件路径范围，最多 100 项'),
  })
  .strict()
const gitShowOutput = gitListResult.extend({
  commit: gitCommitMetadata,
  diff: z.string().describe('已安全读取的差异正文'),
  files: z.array(z.string()).describe('允许公开的工作区相对文件路径列表'),
})

/** git.blame 的设备 RPC 输入和原始结果契约。 */
const gitBlameInput = z
  .object({
    path: gitPath,
    ref: gitRef.default('HEAD'),
    startLine: z
      .number()
      .int()
      .min(1)
      .max(1000000)
      .default(1)
      .describe('起始行号，从 1 开始，默认 1'),
    limit: z
      .number()
      .int()
      .min(1)
      .max(500)
      .default(100)
      .describe('最多返回的行数，默认 100，最大 500'),
  })
  .strict()
const gitBlameOutput = gitListResult.extend({
  lines: z.array(
    z.object({
      line: z.number().int().describe('从 1 开始的行号'),
      hash: z.string().describe('完整 Git 对象 ID'),
      author: z.string().describe('提交作者名称'),
      text: z.string().describe('匹配或归属的行文本'),
    }),
  ),
})

/** git.grep 的设备 RPC 输入和原始结果契约。 */
const gitGrepInput = z
  .object({
    query: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[^\r\n\0]+$/)
      .describe('固定搜索文本，区分大小写，不支持正则或换行'),
    ref: gitRef.default('HEAD'),
    path: gitPath.default('.'),
    limit: gitListLimit,
  })
  .strict()
const gitGrepOutput = gitListResult.extend({
  matches: z.array(
    z.object({
      path: z.string().describe('工作区相对文件路径'),
      line: z.number().int().describe('从 1 开始的行号'),
      text: z.string().describe('匹配或归属的行文本'),
    }),
  ),
})

/** git.rev_parse 的设备 RPC 输入和原始结果契约。 */
const gitRevParseInput = z.object({ ref: gitRef.default('HEAD') }).strict()
const gitRevParseOutput = z.object({
  ref: z.string().describe('已解析的 Git 引用'),
  hash: z.string().describe('完整 Git 对象 ID'),
})

/** 该业务子领域的设备 RPC 与公开 MCP 契约就近定义。 */
export const GitHistoryContracts = {
  'git.commit': {
    input: gitCommitInput,
    output: gitCommitOutput,
    mcpInput: gitCommitInput.extend({ workspaceId }),
    mcpOutput: gitCommitOutput,
  },
  'git.log': {
    input: gitLogInput,
    output: gitLogOutput,
    mcpInput: gitLogInput.extend({ workspaceId }),
    mcpOutput: z.object({ value: gitLogOutput.describe('最近的 Git 提交列表') }),
  },
  'git.show': {
    input: gitShowInput,
    output: gitShowOutput,
    mcpInput: gitShowInput.extend({ workspaceId }),
    mcpOutput: gitShowOutput,
  },
  'git.blame': {
    input: gitBlameInput,
    output: gitBlameOutput,
    mcpInput: gitBlameInput.extend({ workspaceId }),
    mcpOutput: gitBlameOutput,
  },
  'git.grep': {
    input: gitGrepInput,
    output: gitGrepOutput,
    mcpInput: gitGrepInput.extend({ workspaceId }),
    mcpOutput: gitGrepOutput,
  },
  'git.rev_parse': {
    input: gitRevParseInput,
    output: gitRevParseOutput,
    mcpInput: gitRevParseInput.extend({ workspaceId }),
    mcpOutput: gitRevParseOutput,
  },
} as const
