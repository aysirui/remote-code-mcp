/** command 领域的操作元数据，与输入输出契约就近组织。 */
export const CommandDefinitions = {
  'command.list': {
    permission: 'command',
    label: '查看命令',
    description: '列出已授权工作区内可用的登记命令，仅返回命令 ID 和名称',
    summary: '查询已登记命令',
    approvalTitle: '命令查询审批',
    readOnly: true,
  },
  'command.run': {
    permission: 'command',
    label: '执行命令',
    description:
      '在已授权工作区运行登记命令或临时程序，遵循 Runtime 本地审批及安全规则。直接文件查询、读写、搜索、复制、移动、删除必须使用 file_* 专用工具；Git 操作必须使用 git_* 专用工具（配置诊断使用 git_config_list）。本工具用于项目构建、测试、格式化等任务及其他受控程序执行，不是文件或 Git 操作的替代入口。成功和已记录的命令失败结果包含 requestId，用于日志及审计追踪；中间命令结果由调用方处理，任务结束后使用 task_report_result 汇报实际完成情况',
    summary: '执行命令',
    approvalTitle: '命令执行审批',
    readOnly: false,
  },
} as const
