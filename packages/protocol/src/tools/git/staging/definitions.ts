/** git/staging 领域的操作元数据，与输入输出契约就近组织。 */
export const GitStagingDefinitions = {
  'git.add': {
    permission: 'gitWrite',
    label: '暂存变更',
    description: '将已授权工作区内的指定文件加入 Git 暂存区，遵循本机 Git 权限和审批策略',
    summary: '暂存文件',
    approvalTitle: 'Git 暂存审批',
    readOnly: false,
  },
} as const
