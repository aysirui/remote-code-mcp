import { eq } from 'drizzle-orm'

import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import * as S from '../../../../infrastructure/database/schema'
import type { McpToolDefinition } from '../register'

/** device_list 只查询当前用户的设备，在线状态来自实时连接。 */
export const deviceList = {
  name: 'device_list',
  description: McpToolDefinitions['device_list'].description,
  readOnly: McpToolDefinitions['device_list'].readOnly,
  inputSchema: McpToolInputs.device_list,
  outputSchema: McpToolOutputs.device_list,
  async execute(_args, { store, hub, userId }) {
    const devices = await store.db.select().from(S.devices).where(eq(S.devices.userId, userId))
    return devices.map((device) => ({
      id: device.id,
      name: device.name,
      online: hub.isOnline(device.id),
      status: device.status,
    }))
  },
} satisfies McpToolDefinition<typeof McpToolInputs.device_list, unknown>
