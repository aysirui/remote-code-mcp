/** Server 本地 MCP 工具元数据。 */
export const WorkspaceDefinitions = {
  workspace_list: {
    label: '查看工作区列表',
    description: '列出已授权工作区及其权限、策略和在线状态；调用其他工具时使用返回的 workspaceId',
    readOnly: true,
  },
} as const
