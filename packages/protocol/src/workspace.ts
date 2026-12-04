import { z } from 'zod'

/** 每个工具域的独立访问策略。deny 永远拒绝；approval 按工具域审批（命令内置及白名单免审批）；allow 免常规逐次确认，强制安全规则始终生效。 */
export const AccessPolicySchema = z.enum(['deny', 'approval', 'allow'])
export const WorkspacePoliciesSchema = z.object({
  file: AccessPolicySchema,
  git: AccessPolicySchema,
  command: AccessPolicySchema,
})

/** Runtime 本地可读写权限；云端仅同步展示。 */
export const PermissionSchema = z.object({
  read: z.boolean(),
  write: z.boolean(),
})

/** 设备同步到 Server 的最小工作区公开信息，不包含任何本地路径或项目结构。 */
export const WorkspacePublicSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(128),
  permissions: PermissionSchema,
  policies: WorkspacePoliciesSchema,
  enabled: z.boolean(),
})

export type AccessPolicy = z.infer<typeof AccessPolicySchema>
export type WorkspacePolicies = z.infer<typeof WorkspacePoliciesSchema>
export type Permissions = z.infer<typeof PermissionSchema>
export type WorkspacePublic = z.infer<typeof WorkspacePublicSchema>
