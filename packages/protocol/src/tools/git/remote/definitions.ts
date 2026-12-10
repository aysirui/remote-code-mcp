/** git/remote 领域的操作元数据，与输入输出契约就近组织。 */
export const GitRemoteDefinitions = {
  'git.remote_list': {
    permission: 'gitRead',
    label: '查看远程仓库',
    description: '查询远程仓库名称及脱敏地址；遵循本机 Git 权限、安全规则和资源限制',
    summary: '查询远程仓库名称及脱敏地址',
    approvalTitle: 'Git 查看远程仓库审批',
    readOnly: true,
  },
  'git.fetch': {
    permission: 'gitWrite',
    label: '获取远程分支',
    description: '获取已配置 HTTPS 远程仓库的指定分支；遵循本机 Git 权限、安全规则和资源限制',
    summary: '获取已配置 HTTPS 远程仓库的指定分支',
    approvalTitle: 'Git 获取远程分支审批',
    readOnly: false,
  },
  'git.pull': {
    permission: 'gitWrite',
    label: '拉取远程分支',
    description:
      '从已配置 HTTPS 远程获取并仅快进合并（要求干净工作树）；遵循本机 Git 权限、安全规则和资源限制',
    summary: '从已配置 HTTPS 远程获取并仅快进合并（要求干净工作树）',
    approvalTitle: 'Git 拉取远程分支审批',
    readOnly: false,
  },
  'git.push': {
    permission: 'gitWrite',
    label: '推送远程分支',
    description:
      '将指定本地分支普通推送到已配置 HTTPS 远程（禁止强推）；遵循本机 Git 权限、安全规则和资源限制',
    summary: '将指定本地分支普通推送到已配置 HTTPS 远程（禁止强推）',
    approvalTitle: 'Git 推送远程分支审批',
    readOnly: false,
  },
} as const
