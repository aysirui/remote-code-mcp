/** git/integration 领域的操作元数据，与输入输出契约就近组织。 */
export const GitIntegrationDefinitions = {
  'git.merge': {
    permission: 'gitWrite',
    label: '合并提交',
    description: '仅快进合并指定提交（要求干净工作树）；遵循本机 Git 权限、安全规则和资源限制',
    summary: '仅快进合并指定提交（要求干净工作树）',
    approvalTitle: 'Git 合并提交审批',
    readOnly: false,
  },
  'git.cherry_pick': {
    permission: 'gitWrite',
    label: '拣选提交',
    description: '拣选一个非合并提交（要求干净工作树）；遵循本机 Git 权限、安全规则和资源限制',
    summary: '拣选一个非合并提交（要求干净工作树）',
    approvalTitle: 'Git 拣选提交审批',
    readOnly: false,
  },
  'git.revert': {
    permission: 'gitWrite',
    label: '撤销提交',
    description: '撤销一个非合并提交（要求干净工作树）；遵循本机 Git 权限、安全规则和资源限制',
    summary: '撤销一个非合并提交（要求干净工作树）',
    approvalTitle: 'Git 撤销提交审批',
    readOnly: false,
  },
} as const
