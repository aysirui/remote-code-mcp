import { eq } from 'drizzle-orm'

import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import * as S from '../../../../infrastructure/database/schema'
import type { McpToolDefinition } from '../register'

/** workspace_list 返回当前用户的工作区和授权状态，省略 Runtime 本地路径。 */
export const workspaceList = {
  name: 'workspace_list',
  description: McpToolDefinitions['workspace_list'].description,
  readOnly: McpToolDefinitions['workspace_list'].readOnly,
  inputSchema: McpToolInputs.workspace_list,
  outputSchema: McpToolOutputs.workspace_list,
  async execute(_args, { store, hub, userId }) {
    const workspaces = await store.db
      .select()
      .from(S.workspaces)
      .where(eq(S.workspaces.userId, userId))
    return workspaces.map((workspace) => ({
      workspaceId: workspace.id,
      name: workspace.name,
      deviceId: workspace.deviceId,

      enabled: workspace.localEnabled,
      policies: {
        fileRead: workspace.localFileReadPolicy,
        fileWrite: workspace.localFileWritePolicy,
        gitRead: workspace.localGitReadPolicy,
        gitWrite: workspace.localGitWritePolicy,
        command: workspace.localCommandPolicy,
      },
      online: hub.isOnline(workspace.deviceId),
    }))
  },
} satisfies McpToolDefinition<typeof McpToolInputs.workspace_list, unknown>
