/** git/tag 领域的操作元数据，与输入输出契约就近组织。 */
export const GitTagDefinitions = {
  'git.tag_list': {
    permission: 'gitRead',
    label: '查看标签列表',
    description: '查询 Git 标签列表；遵循本机 Git 权限、安全规则和资源限制',
    summary: '查询 Git 标签列表',
    approvalTitle: 'Git 查看标签列表审批',
    readOnly: true,
  },
  'git.tag_create': {
    permission: 'gitWrite',
    label: '创建标签',
    description: '创建轻量标签（不覆盖）；遵循本机 Git 权限、安全规则和资源限制',
    summary: '创建轻量标签（不覆盖）',
    approvalTitle: 'Git 创建标签审批',
    readOnly: false,
  },
  'git.tag_delete': {
    permission: 'gitWrite',
    label: '删除标签',
    description: '删除指定本地标签；遵循本机 Git 权限、安全规则和资源限制',
    summary: '删除指定本地标签',
    approvalTitle: 'Git 删除标签审批',
    readOnly: false,
  },
} as const
