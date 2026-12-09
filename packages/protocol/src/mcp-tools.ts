import { z } from 'zod'

import { FileReadInputSchema, FileWriteInputSchema, ToolInputs } from './tool-inputs'
import { ToolOutputs } from './tool-outputs'
import { WorkspacePoliciesSchema } from './workspace'

/** MCP 操作的目标工作区标识；不包含 Runtime 本地路径。 */
const workspaceId = z.string().describe('已授权的工作区 ID，通过 workspace_list 获取')

/** MCP 输入契约：从 RPC 参数派生，补充工作区路由与公开工具的参数限制。 */
export const McpToolInputs = {
  device_list: z.object({}),
  workspace_list: z.object({}),
  'file.list': ToolInputs['file.list'].extend({ workspaceId }),
  'file.stat': ToolInputs['file.stat'].extend({ workspaceId }),
  'file.read': FileReadInputSchema.extend({
    workspaceId,
    encoding: FileReadInputSchema.shape.encoding.describe(
      '读取方式：utf8 返回文本，stream 获取无需 OAuth 请求头的一次性下载地址',
    ),
  }),
  'file.search': ToolInputs['file.search'].extend({ workspaceId }),
  'file.write': FileWriteInputSchema.safeExtend({ workspaceId }),
  'file.mkdir': ToolInputs['file.mkdir'].extend({ workspaceId }),
  'file.move': ToolInputs['file.move'].extend({ workspaceId }),
  'file.delete': ToolInputs['file.delete'].extend({ workspaceId }),
  'git.status': ToolInputs['git.status'].extend({ workspaceId }),
  'git.log': ToolInputs['git.log'].extend({ workspaceId }),
  'git.diff': ToolInputs['git.diff'].extend({ workspaceId }),
  'git.add': ToolInputs['git.add'].extend({ workspaceId }),
  'git.commit': ToolInputs['git.commit'].extend({ workspaceId }),
  'command.list': ToolInputs['command.list'].extend({ workspaceId }),
  // MCP SDK 要求对象输入；字段复用联合契约，两种形式的互斥校验在转发前使用原契约执行。
  'command.run': z
    .object({
      workspaceId,
      command: ToolInputs['command.run'].options[0].shape.command.optional(),
      executable: ToolInputs['command.run'].options[1].shape.executable.optional(),
      args: ToolInputs['command.run'].options[1].shape.args
        .unwrap()
        .optional()
        .describe(ToolInputs['command.run'].options[1].shape.args.description!),
    })
    .strict(),
  'task.report_result': z
    .object({
      workspaceIds: z.array(workspaceId).min(1).max(10).describe('任务涉及的已授权工作区 ID'),
      title: z.string().trim().min(1).max(120).describe('任务标题'),
      status: z
        .enum(['success', 'partial', 'failed', 'cancelled'])
        .describe('任务最终状态，不代表 Server 独立核验'),
      summary: z.string().trim().min(1).max(500).describe('实际任务结果摘要，不包含敏感信息'),
      completed: z
        .array(z.string().trim().min(1).max(160))
        .max(10)
        .optional()
        .describe('实际完成的主要事项'),
      checks: z
        .array(
          z
            .object({
              name: z.string().trim().min(1).max(80).describe('验收项目名称'),
              status: z
                .enum(['passed', 'failed', 'skipped'])
                .describe('实际最终验收状态，未执行为 skipped'),
              detail: z
                .string()
                .trim()
                .min(1)
                .max(160)
                .optional()
                .describe('必要的结果说明，不包含原始日志'),
            })
            .strict(),
        )
        .max(15)
        .optional()
        .describe('最终验收项目；无需验收时省略'),
      issues: z
        .array(z.string().trim().min(1).max(160))
        .max(10)
        .optional()
        .describe('遗留问题及未完成事项'),
    })
    .strict(),
}

/** 原文件流的上传和下载地址均有领取期限，单位为 Unix 毫秒。 */
const expiresAt = z.number().int().optional().describe('传输地址过期时间，Unix 毫秒时间戳')

/** MCP 结构化输出契约：数组和字符串包装为 value。 */
export const McpToolOutputs = {
  device_list: z.object({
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
  workspace_list: z.object({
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
  'file.list': z.object({ value: ToolOutputs['file.list'].describe('指定目录的可访问目录项列表') }),
  'file.stat': ToolOutputs['file.stat'],
  'file.read': ToolOutputs['file.read']
    .omit({ originalSize: true })
    .partial({ mimeType: true, size: true, sha256: true })
    .extend({
      encoding: ToolOutputs['file.read'].shape.encoding.describe(
        '读取方式：utf8 对应文本，stream 对应原文件下载地址',
      ),
      url: z.string().optional().describe('一次性下载凭据，直接 GET，无需 OAuth 请求头'),
      method: z.literal('GET').optional().describe('下载文件时使用的 HTTP 方法'),
      expiresAt,
    }),
  'file.search': ToolOutputs['file.search'],
  'file.write': ToolOutputs['file.write'].partial({ sha256: true, written: true }).extend({
    url: z
      .string()
      .optional()
      .describe('按 expiresAt 限时有效的一次性上传凭据，直接 PUT 完整原始字节，无需 OAuth 请求头'),
    method: z.literal('PUT').optional().describe('上传原始字节时使用的 HTTP 方法'),
    expiresAt,
  }),
  'file.mkdir': ToolOutputs['file.mkdir'],
  'file.move': ToolOutputs['file.move'],
  'file.delete': ToolOutputs['file.delete'],
  'git.status': z.object({ value: ToolOutputs['git.status'] }),
  'git.log': z.object({ value: ToolOutputs['git.log'].describe('最近的 Git 提交列表') }),
  'git.diff': ToolOutputs['git.diff'],
  'git.add': ToolOutputs['git.add'],
  'git.commit': ToolOutputs['git.commit'],
  'command.list': z.object({
    value: ToolOutputs['command.list'].describe('可用登记命令的公开信息列表'),
  }),
  'command.run': ToolOutputs['command.run'].extend({
    requestId: z.uuid().describe('Server 记录的命令请求编号，用于日志及审计追踪'),
  }),
  'task.report_result': z.object({
    reportId: z.uuid().describe('任务报告编号，不是持久化任务 ID'),
    status: z
      .enum(['sent', 'partial', 'failed', 'no_recipients', 'duplicate'])
      .describe('渠道投递结果；sent 仅表示渠道接受请求，duplicate 表示短期内相同报告已处理'),
    deliveries: z
      .array(
        z.object({
          channel: z.string().describe('当前账号绑定的 Bot 或任务相关 Runtime 渠道'),
          status: z
            .enum(['sent', 'failed', 'unknown'])
            .describe('渠道接受、失败或无法确认是否送达'),
          errorCode: z.string().optional().describe('稳定投递错误码'),
        }),
      )
      .describe('各渠道实际返回的投递状态'),
  }),
}
