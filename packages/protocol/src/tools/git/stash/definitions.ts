/** git/stash 领域的操作元数据，与输入输出契约就近组织。 */
export const GitStashDefinitions = {
  'git.stash_list': {
    permission: 'gitRead',
    label: '查看储藏记录',
    description: '查询 Git 储藏记录；遵循本机 Git 权限、安全规则和资源限制',
    summary: '查询 Git 储藏记录',
    approvalTitle: 'Git 查看储藏记录审批',
    readOnly: true,
  },
  'git.stash_push': {
    permission: 'gitWrite',
    label: '储藏变更',
    description: '储藏已跟踪文件的修改，不包含未跟踪文件；遵循本机 Git 权限、安全规则和资源限制',
    summary: '储藏已跟踪文件的修改，不包含未跟踪文件',
    approvalTitle: 'Git 储藏变更审批',
    readOnly: false,
  },
  'git.stash_apply': {
    permission: 'gitWrite',
    label: '应用储藏',
    description: '应用指定储藏（要求干净工作树）；遵循本机 Git 权限、安全规则和资源限制',
    summary: '应用指定储藏（要求干净工作树）',
    approvalTitle: 'Git 应用储藏审批',
    readOnly: false,
  },
  'git.stash_pop': {
    permission: 'gitWrite',
    label: '应用并移除储藏',
    description: '应用并删除指定储藏（要求干净工作树）；遵循本机 Git 权限、安全规则和资源限制',
    summary: '应用并删除指定储藏（要求干净工作树）',
    approvalTitle: 'Git 应用并移除储藏审批',
    readOnly: false,
  },
  'git.stash_drop': {
    permission: 'gitWrite',
    label: '删除储藏',
    description: '删除指定储藏；遵循本机 Git 权限、安全规则和资源限制',
    summary: '删除指定储藏',
    approvalTitle: 'Git 删除储藏审批',
    readOnly: false,
  },
} as const
