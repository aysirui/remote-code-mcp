/** git/history 领域的操作元数据，与输入输出契约就近组织。 */
export const GitHistoryDefinitions = {
  'git.commit': {
    permission: 'gitWrite',
    label: '创建提交',
    description: '提交已授权工作区的当前 Git 暂存区，遵循本机 Git 权限和审批策略',
    summary: '提交暂存区变更',
    approvalTitle: 'Git 提交审批',
    readOnly: false,
  },
  'git.log': {
    permission: 'gitRead',
    label: '查看提交记录',
    description: '查看已授权工作区的最近 Git 提交，返回提交哈希、日期、作者和标题',
    summary: '查询 Git 提交历史',
    approvalTitle: 'Git 历史查询审批',
    readOnly: true,
  },
  'git.show': {
    permission: 'gitRead',
    label: '查看提交详情',
    description: '查看指定提交及安全文件差异；遵循本机 Git 权限、安全规则和资源限制',
    summary: '查看指定提交及安全文件差异',
    approvalTitle: 'Git 查看提交详情审批',
    readOnly: true,
  },
} as const
