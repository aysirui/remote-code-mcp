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
    additionalPermissions: ['fileRead', 'fileWrite', 'gitRead', 'gitWrite'],
    label: '执行命令',
    description:
      '通用本地程序执行：在已授权工作区运行登记命令或临时程序（executable + args），适用于构建、测试、开发工具及专用 File/Git 工具无法覆盖的场景。常规文件与 Git 操作优先使用专用工具，禁止借本工具规避授权、审批或安全拦截。执行同时受五类权限约束；明确禁止的操作直接拒绝，未知工具及内联脚本按授权执行。未开启命令沙箱时工作目录不限制程序访问范围，开启后由本机沙箱策略限制资源，无法满足时拒绝执行。结果包含 requestId；任务结束后使用 task_report_result 汇报实际结果。',
    summary: '执行命令',
    approvalTitle: '命令执行审批',
    readOnly: false,
  },
} as const
