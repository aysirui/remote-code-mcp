import { z } from 'zod'

import { WorkspacePoliciesSchema } from '../../workspace.js'

/** Server 本地工具契约，不属于设备 RPC 操作。 */
export const WorkspaceContracts = {
  workspace_list: {
    mcpInput: z.object({}),
    mcpOutput: z.object({
      value: z
        .array(
          z.object({
            workspaceId: z.string().describe('已授权的工作区 ID，用于调用工作区工具'),
            name: z.string().describe('工作区显示名称'),
            deviceId: z.string().describe('工作区所属设备 ID'),
            enabled: z.boolean().describe('工作区授权是否已启用'),
            policies: WorkspacePoliciesSchema.describe(
              '文件读取、文件修改、Git 读取、Git 修改及命令执行策略',
            ),
            online: z.boolean().describe('工作区所属设备当前是否在线'),
          }),
        )
        .describe('当前用户的已授权工作区列表，不包含本地绝对路径'),
    }),
  },
} as const
