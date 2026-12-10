/** git/worktree 领域的操作元数据，与输入输出契约就近组织。 */
export const GitWorktreeDefinitions = {
  'git.status': {
    permission: 'gitRead',
    label: '查看 Git 状态',
    description: '查看已授权工作区的 Git 状态',
    summary: '查询 Git 工作区状态',
    approvalTitle: 'Git 状态查询审批',
    readOnly: true,
  },
  'git.diff': {
    permission: 'gitRead',
    label: '查看代码差异',
    description:
      '查看已授权工作区的未暂存、已暂存或全部 Git 差异，可指定文件，返回完整性与跳过提示',
    summary: '查询 Git 变更差异',
    approvalTitle: 'Git 差异查询审批',
    readOnly: true,
  },
  'git.ls_files': {
    permission: 'gitRead',
    label: '查询 Git 文件清单',
    description: '查询 Git 文件清单；遵循本机 Git 权限、安全规则和资源限制',
    summary: '查询 Git 文件清单',
    approvalTitle: '查询 Git 文件清单审批',
    readOnly: true,
  },
  'git.restore': {
    permission: 'gitWrite',
    label: '恢复文件',
    description: '恢复指定普通文件，默认只取消暂存；遵循本机 Git 权限、安全规则和资源限制',
    summary: '恢复指定普通文件，默认只取消暂存',
    approvalTitle: 'Git 恢复文件审批',
    readOnly: false,
  },
} as const
