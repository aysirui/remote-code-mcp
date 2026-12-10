import { BadRequestException, Injectable, UnauthorizedException } from '@nestjs/common'

import { hash, secret, uid } from '../../common/security'

import { OAuthRepository } from './oauth.repository'
import { parseOAuthRedirect } from './oauth-redirect'
import { oauthLog } from './oauth-telemetry'
import { canonicalResource } from './oauth-utils'

/**
 * 业务用途：OAuth 授权服务，为 AI 客户端访问 RCM 提供标准授权及凭据管理能力。
 *
 * 主要职责：处理客户端注册、授权确认、授权码兑换、Token 校验及刷新轮换。
 * 职责边界：数据持久化与事务由 OAuthRepository 负责，HTTP 协议入口由 OAuthController 处理。
 * 安全约束：校验凭据有效性、授权范围及客户端关联关系，遵循授权码和刷新凭据的生命周期规则。
 */
@Injectable()
export class OAuthService {
  constructor(private readonly repository: OAuthRepository) {}

  /** 验证 MCP Token，返回用户、授权客户端 ID 和仅供服务端复查的摘要。 */
  async token(raw: string) {
    return this.tokenByHash(hash(raw))
  }

  /** 按摘要复查原授权是否有效；一次性传输地址无需保存或交付原始 Token。 */
  async tokenByHash(tokenHash: string) {
    const t = await this.repository.accessToken(tokenHash)
    if (
      !t ||
      t.revokedAt ||
      t.resource !== canonicalResource() ||
      !t.scope.split(' ').includes('mcp:tools')
    )
      throw new UnauthorizedException('Invalid MCP token')
    // 新版 Token 必须关联仍有效的持久授权；grantId 为空仅兼容历史迁移前签发的 Token。
    if (t.grantId) {
      const grant = await this.repository.activeGrant(t.grantId)
      if (!grant || grant.userId !== t.userId || grant.clientId !== t.clientId)
        throw new UnauthorizedException('OAuth authorization revoked')
    }
    const u = await this.repository.user(t.userId)
    if (!u || u.status !== 'active') throw new UnauthorizedException()
    return { ...u, clientId: t.clientId, tokenHash }
  }

  /** 查询动态注册的客户端元数据，供授权流程校验回调 URI。 */
  async client(id: string) {
    return this.repository.client(id)
  }
  /** 动态客户端注册：限制回调数量、URI 和认证模式。 */
  async registerClient(body: Record<string, unknown>) {
    const uris = body.redirect_uris
    if (
      !Array.isArray(uris) ||
      !uris.length ||
      uris.length > 8 ||
      !uris.every((uri: unknown) => typeof uri === 'string' && parseOAuthRedirect(uri))
    )
      throw new BadRequestException('Invalid redirect URIs')
    if (body.token_endpoint_auth_method && body.token_endpoint_auth_method !== 'none')
      throw new BadRequestException('Public PKCE clients only')
    const clientId = uid()
    const clientName = String(body.client_name || 'MCP Client')
    await this.repository.registerClient({
      clientId,
      redirectUris: uris as string[],
      clientName: clientName.slice(0, 255),
    })
    oauthLog('client.registered', { clientId, clientName: clientName.slice(0, 100) })
    return {
      client_id: clientId,
      client_name: body.client_name || 'MCP Client',
      redirect_uris: uris,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    }
  }
  /** 按刷新令牌摘要执行原子旋转；可选 clientId 必须匹配归属，requestId 仅关联诊断日志。返回新令牌或拒绝结果。 */
  async rotateRefreshToken(clientId: string | undefined, refreshToken: string, requestId?: string) {
    return this.repository.rotateRefreshToken(hash(refreshToken), clientId, requestId)
  }
  /** 查询授权码，兑换前由调用方验证 PKCE 和客户端参数。 */
  async authorizationCode(rawCode: string) {
    return this.repository.authorizationCode(hash(rawCode))
  }

  /** 原子消费授权码，避免并发重复签发凭据。 */
  async redeemAuthorizationCode(params: {
    codeId: string
    clientId: string
    redirectUri: string
    resource: string
    codeChallenge: string
    access: string
    refresh: string
  }) {
    return this.repository.redeemAuthorizationCode(params)
  }
  /** 创建浏览器授权确认状态，数据库只保存 CSRF 摘要。 */
  async createConsent(csrf: string, userId: string) {
    await this.repository.createConsent(hash(csrf), userId, new Date(Date.now() + 300000))
  }

  /** 原子消费授权确认并签发授权码；相同确认只能成功一次。 */
  async confirmConsent(userId: string, csrf: string, body: Record<string, string>) {
    const client = await this.client(String(body.client_id || ''))
    if (
      !client ||
      !JSON.parse(client.redirectUris).includes(body.redirect_uri) ||
      !parseOAuthRedirect(body.redirect_uri) ||
      body.code_challenge_method !== 'S256' ||
      !/^[A-Za-z0-9_-]{43}$/.test(String(body.code_challenge || '')) ||
      body.response_type !== 'code' ||
      body.resource !== canonicalResource()
    )
      return null
    const code = secret()
    const consumed = await this.repository.consumeConsentAndCreateCode({
      csrfHash: hash(csrf),
      userId,
      codeHash: hash(code),
      clientId: client.clientId,
      redirectUri: body.redirect_uri,
      codeChallenge: body.code_challenge,
      scope: 'mcp:tools',
      resource: canonicalResource(),
      expiresAt: new Date(Date.now() + 300000),
    })
    return consumed ? { code, clientId: client.clientId } : null
  }
}
