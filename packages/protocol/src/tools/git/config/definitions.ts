/** Git 配置诊断仅公开配置键和安全策略，不提供任意配置读取或修改。 */
export const GitConfigDefinitions = {
  'git.config_list': {
    permission: 'gitRead',
    label: '诊断 Git 配置',
    description:
      '查询已授权独立仓库的本地 Git 配置键及明确危险配置的拦截状态，不加载外部配置、不返回配置值，不执行其他 Git 操作',
    summary: '诊断 Git 配置及拦截项',
    approvalTitle: 'Git 配置诊断审批',
    readOnly: true,
  },
} as const
