/** git/branch 领域的操作元数据，与输入输出契约就近组织。 */
export const GitBranchDefinitions = {
  'git.branch_list': {
    permission: 'gitRead',
    label: '查看分支列表',
    description: '查询本地及远程跟踪分支；遵循本机 Git 权限、安全规则和资源限制',
    summary: '查询本地及远程跟踪分支',
    approvalTitle: 'Git 查看分支列表审批',
    readOnly: true,
  },
  'git.branch_create': {
    permission: 'gitWrite',
    label: '创建分支',
    description: '创建本地分支（不切换）；遵循本机 Git 权限、安全规则和资源限制',
    summary: '创建本地分支（不切换）',
    approvalTitle: 'Git 创建分支审批',
    readOnly: false,
  },
  'git.branch_delete': {
    permission: 'gitWrite',
    label: '删除分支',
    description: '删除已合并的本地分支（不强制）；遵循本机 Git 权限、安全规则和资源限制',
    summary: '删除已合并的本地分支（不强制）',
    approvalTitle: 'Git 删除分支审批',
    readOnly: false,
  },
  'git.switch': {
    permission: 'gitWrite',
    label: '切换分支',
    description: '切换到已有本地分支（要求干净工作树）；遵循本机 Git 权限、安全规则和资源限制',
    summary: '切换到已有本地分支（要求干净工作树）',
    approvalTitle: 'Git 切换分支审批',
    readOnly: false,
  },
} as const
