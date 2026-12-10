import { z } from 'zod'

export const gitPath = z.string().min(1).max(500).describe('工作区相对路径，禁止路径穿越和敏感路径')
export const gitPattern = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[^:\\\\\r\n\0]+$/)
  .describe('Git 文件匹配模式，支持 * 和 ?，不接受 pathspec magic')
export const gitRef = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/)
  .describe('HEAD、提交哈希或普通分支/标签引用，不接受表达式、选项或对象路径')
export const gitName = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/)
  .describe('普通分支或标签名称')
export const gitRemoteName = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)
  .describe('已在仓库中配置的远程名称，不接受 URL')
export const gitStashIndex = z
  .number()
  .int()
  .min(0)
  .max(200)
  .default(0)
  .describe('储藏序号，默认最新一条')
export const gitListLimit = z
  .number()
  .int()
  .min(1)
  .max(5000)
  .default(200)
  .describe('最大返回条数，仍受工作区资源限制')
export const gitListResult = z.object({
  complete: z.boolean().describe('结果是否完整；安全排除或截断时为 false'),
  truncated: z.boolean().describe('是否受到数量或输出大小限制'),
  skippedCount: z.number().int().nonnegative().describe('因安全规则排除的候选数量'),
})
export const gitCommitMetadata = z.object({
  hash: z.string().describe('完整提交对象 ID'),
  author: z.string().describe('提交作者名称'),
  date: z.string().describe('提交作者时间，ISO 8601 格式'),
  subject: z.string().describe('提交标题'),
  parents: z.array(z.string()).describe('父提交对象 ID 列表'),
})
