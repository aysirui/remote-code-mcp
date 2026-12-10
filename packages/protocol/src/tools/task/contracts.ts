import { z } from 'zod'

import { workspaceId } from '../workspace-id.js'

/** Server 本地工具契约，不属于设备 RPC 操作。 */
export const TaskContracts = {
  'task.report_result': {
    mcpInput: z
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
    mcpOutput: z.object({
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
  },
} as const
