/** 列表显示短标识，完整值始终保留在详情中。 */
export const shortId = (value?: string | null) =>
  !value ? '未记录' : value.length > 16 ? value.slice(0, 8) + '…' + value.slice(-4) : value
export function dateParts(value?: string | null) {
  const date = value ? new Date(value) : null
  if (!date || Number.isNaN(date.getTime())) return { date: '暂无记录', time: '' }
  return {
    date: date.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' }),
    time: date.toLocaleTimeString('zh-CN', { hour12: false }),
  }
}
export const fullDate = (value?: string | null) => {
  const parts = dateParts(value)
  return [parts.date, parts.time].filter(Boolean).join(' ')
}
export const roleLabel = (value: string) =>
  (({ super_admin: '超级管理员', admin: '管理员', user: '普通用户' }) as Record<string, string>)[
    value
  ] || value
export const resourceLabel = (value?: string | null) =>
  (
    ({ user: '用户', device: '设备', workspace: '工作区', oauth_client: 'AI 客户端' }) as Record<
      string,
      string
    >
  )[value || ''] ||
  value ||
  '未记录'
/** 将 Server 安全审计事件标识转换为中文名称；未知事件保留原标识。 */
export const eventLabel = (value: string) =>
  (
    ({
      'settings.update': '更新运行配置',
      'workspace.revoke': '撤销工作区授权',
      'device.revoke': '撤销设备授权',
      'oauth.grant.created': '创建 AI 授权',
      'oauth.grant.revoke': '撤销 AI 授权',
      'user.status.change': '变更用户状态',
    }) as Record<string, string>
  )[value] || value
