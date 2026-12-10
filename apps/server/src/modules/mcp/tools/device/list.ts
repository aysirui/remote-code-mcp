import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolDefinition } from '../register'

/** device_list 只查询当前用户的设备，在线状态来自实时连接。 */
export const deviceList = {
  name: 'device_list',
  description: McpToolDefinitions['device_list'].description,
  readOnly: McpToolDefinitions['device_list'].readOnly,
  inputSchema: McpToolInputs.device_list,
  outputSchema: McpToolOutputs.device_list,
  async execute(_args, { deviceQuery, userId }) {
    return deviceQuery.listDevices(userId)
  },
} satisfies McpToolDefinition<typeof McpToolInputs.device_list, unknown>
