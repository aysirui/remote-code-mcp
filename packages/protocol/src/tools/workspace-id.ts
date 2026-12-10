import { z } from 'zod'

/** MCP 请求的工作区路由标识，不包含 Runtime 本机路径。 */
export const workspaceId = z.string().describe('已授权的工作区 ID，通过 workspace_list 获取')
