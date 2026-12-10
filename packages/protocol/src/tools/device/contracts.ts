import { z } from 'zod'

/** Server 本地工具契约，不属于设备 RPC 操作。 */
export const DeviceContracts = {
  device_list: {
    mcpInput: z.object({}),
    mcpOutput: z.object({
      value: z
        .array(
          z.object({
            id: z.string().describe('设备 ID'),
            name: z.string().describe('设备显示名称'),
            online: z.boolean().describe('设备当前是否在线'),
            status: z.string().describe('设备登记状态'),
          }),
        )
        .describe('当前用户的设备列表'),
    }),
  },
} as const
