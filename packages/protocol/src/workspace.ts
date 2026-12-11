import { z } from 'zod'

/** 五类独立策略：禁止、逐次审批、自动执行；安全禁止规则始终优先。 */
export const AccessPolicySchema = z.enum(['deny', 'approval', 'allow'])
export const WorkspacePoliciesSchema = z.object({
  fileRead: AccessPolicySchema.describe('目录浏览、文件属性、读取、查找、搜索、复制源及预览的策略'),
  fileWrite: AccessPolicySchema.describe('创建目录、写入、复制目标、移动和删除的策略'),
  gitRead: AccessPolicySchema.describe('Git 状态、历史、文件清单及引用等读取操作的策略'),
  gitWrite: AccessPolicySchema.describe('Git 暂存、提交、分支、储藏及远程同步等修改操作的策略'),
  command: AccessPolicySchema.describe('命令清单及执行的策略；执行同时受文件和 Git 读写策略约束'),
})
/** 无有效授权的工作区默认全部禁止。 */
export const deniedWorkspacePolicies = {
  fileRead: 'deny',
  fileWrite: 'deny',
  gitRead: 'deny',
  gitWrite: 'deny',
  command: 'deny',
} as const

/** 设备同步到 Server 的最小工作区公开信息，不包含任何本地路径或项目结构。 */
export const WorkspacePublicSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(128),
  policies: WorkspacePoliciesSchema,
  enabled: z.boolean(),
})

export type AccessPolicy = z.infer<typeof AccessPolicySchema>
export type WorkspacePolicies = z.infer<typeof WorkspacePoliciesSchema>
export type WorkspacePublic = z.infer<typeof WorkspacePublicSchema>
