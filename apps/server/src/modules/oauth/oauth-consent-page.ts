import type { Resource } from '../../infrastructure/resource/resource'

import type { OAuthRedirectType } from './oauth-redirect'
import { esc } from './oauth-utils'

/** 服务端渲染授权模板：动态文本统一转义，隐藏字段由 Controller 生成并签名。 */
export function renderOAuthConsent(
  resource: Resource,
  data: {
    clientName: string
    email: string
    target: string
    type: OAuthRedirectType
    fields: string
    csrf: string
    issuedAt: string
    signature: string
  },
): string {
  const template = resource.text('oauth/consent.html')
  const values: Record<string, string> = {
    logo: resource.dataUrl('oauth/logo.svg', 'image/svg+xml'),
    favicon: resource.dataUrl('oauth/favicon.svg', 'image/svg+xml'),
    clientName: esc(data.clientName),
    email: esc(data.email),
    target: esc(data.target),
    typeLabel: {
      https: '网页客户端',
      loopback: '本地回环',
      'custom-scheme': '本地应用深链',
    }[data.type],
    fields: data.fields,
    csrf: esc(data.csrf),
    issuedAt: esc(data.issuedAt),
    signature: esc(data.signature),
    returnHint:
      data.type === 'custom-scheme' ? '授权后浏览器将尝试打开本地客户端' : '授权后将返回客户端',
  }

  // 一次替换模板占位符，不递归解释用户输入；仅允许已定义的模板字段。
  return template.replace(/\{\{([a-zA-Z]+)\}\}/g, (_match, key: string) => {
    if (!Object.hasOwn(values, key)) throw Error('未知 OAuth 授权模板字段：' + key)
    return values[key]
  })
}
