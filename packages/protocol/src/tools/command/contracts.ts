import { z } from 'zod'

import { DEFAULT_SETTINGS } from '../../settings.js'
import { workspaceId } from '../workspace-id.js'

/** 登记命令使用 ID；临时命令使用程序和完整参数，遵循本地命令权限及安全规则。两种形式不能混用。 */
export const CommandRunInputSchema = z.union([
  z
    .object({
      command: z
        .string()
        .regex(/^[a-z][a-z0-9_-]{1,39}$/)
        .describe('本地登记的命令 ID；与 executable、args 互斥'),
    })
    .strict(),
  z
    .object({
      executable: z
        .string()
        .trim()
        .min(1)
        .max(260)
        .regex(/^[^\r\n\0]+$/)
        .describe('临时命令的可执行程序；是否审批由本机命令策略与明确安全规则决定'),
      args: z
        .array(
          z
            .string()
            .max(500)
            .regex(/^[^\r\n\0]*$/),
        )
        .max(20)
        .default([])
        .describe('临时命令的完整参数数组，默认空数组；仅与 executable 一起使用'),
    })
    .strict(),
])
/** 命令执行参数，区分登记命令与临时程序两种互斥形式。 */
export type CommandRunInput = z.infer<typeof CommandRunInputSchema>

/** 命令合并输出的 UTF-8 字节上限。 */
export const COMMAND_OUTPUT_LIMIT_BYTES = DEFAULT_SETTINGS.commandOutputLimitBytes

/** command.list 的设备 RPC 输入和原始结果契约。 */
const commandListInput = z.object({})
const commandListOutput = z.array(
  z.object({
    id: z.string().describe('本地登记的命令 ID，可作为 command.run 的 command 参数'),
    name: z.string().describe('命令显示名称'),
  }),
)

/** command.run 的设备 RPC 输入和原始结果契约。 */
const commandRunInput = CommandRunInputSchema
const commandRunOutput = z.object({
  command: z.string().describe('登记命令 ID 或临时命令的可执行程序'),
  exitCode: z.number().int().nullable().describe('进程退出码；进程因信号终止等情况可能为 null'),
  output: z.string().describe('标准输出与标准错误的合并文本，按工作区配置截断；超时由错误码表示'),
  truncated: z.boolean().describe('输出是否因达到大小限制而截断'),
})

/** 该业务子领域的设备 RPC 与公开 MCP 契约就近定义。 */
export const CommandContracts = {
  'command.list': {
    input: commandListInput,
    output: commandListOutput,
    mcpInput: commandListInput.extend({ workspaceId }),
    mcpOutput: z.object({
      value: commandListOutput.describe('可用登记命令的公开信息列表'),
    }),
  },
  'command.run': {
    input: commandRunInput,
    output: commandRunOutput,
    mcpInput: z
      .object({
        workspaceId,
        command: commandRunInput.options[0].shape.command.optional(),
        executable: commandRunInput.options[1].shape.executable.optional(),
        args: commandRunInput.options[1].shape.args
          .unwrap()
          .optional()
          .describe(commandRunInput.options[1].shape.args.description!),
      })
      .strict(),
    mcpOutput: commandRunOutput.extend({
      requestId: z.uuid().describe('Server 记录的命令请求编号，用于日志及审计追踪'),
    }),
  },
} as const
