/** Server 本地 MCP 工具元数据。 */
export const TaskDefinitions = {
  'task.report_result': {
    label: '报告任务结果',
    description:
      '用户任务完成、部分完成、失败或明确中止时，向当前账号已绑定的 Bot 提交一次最终结果摘要。基于实际完成事项、最终验收和遗留问题报告；未执行标记 skipped，不得虚报通过。不要提交中间步骤、单次命令结果、重复通知、原始日志、源代码、凭据或敏感路径。不需要先创建任务或收集命令 requestId。',
    readOnly: false,
  },
} as const
