import {
  BadRequestException,
  HttpException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common'

import type { Request } from 'express'

import { hash, secret } from '../../common/security'
import { env } from '../../config/env'
import { Identity } from '../core/identity'
import { MailService } from '../mail/mail.service'

import { ActivationRepository } from './activation.repository'

/**
 * 业务用途：账号认证服务，为用户提供账号注册、激活及会话认证流程。
 *
 * 主要职责：编排注册、邮箱激活、登录、改密和退出，复用 Identity 的凭据及会话能力。
 * 职责边界：激活记录由 ActivationRepository 管理，凭据及会话基础能力由 Identity 提供，HTTP Cookie 和 CSRF 由 Controller 处理。
 * 安全约束：遵循账号激活、凭据校验及会话有效性规则，不绕过认证流程。
 */
@Injectable()
export class AuthService {
  constructor(
    private readonly identity: Identity,
    private readonly mail: MailService,
    private readonly activations: ActivationRepository,
  ) {}

  /** 公开注册创建未验证的普通账号并发送激活邮件；返回账号摘要与需激活标记。 */
  async register(email: string, password: string) {
    void env.mail
    const user = await this.identity.register(email, password)
    await this.sendActivation(user.id, user.email, true)
    return { id: user.id, email: user.email, activationRequired: true }
  }

  /**
   * 为指定用户生成并发送一次性链接，持有用户行锁限制重发；返回时 SMTP 已接受邮件。
   * registering 区分首次注册与重发的失败文案；事务提交后发信，失败不丢失待激活账号。
   */
  private async sendActivation(userId: string, email: string, registering = false) {
    const raw = secret()
    const issued = await this.activations.issue(userId, hash(raw))
    if (issued.status === 'invalid') throw new BadRequestException('账号无需激活或已禁用')
    if (issued.status === 'cooldown')
      throw new HttpException(
        { message: '请在 ' + issued.retryAfter + ' 秒后重试', retryAfter: issued.retryAfter },
        429,
      )
    try {
      await this.mail.sendActivation(email, raw)
    } catch {
      throw new ServiceUnavailableException({
        code: registering ? 'ACCOUNT_ACTIVATION_SEND_FAILED' : 'ACTIVATION_SEND_FAILED',
        message: registering
          ? '账号已创建，激活邮件发送失败，请稍后重发'
          : '激活邮件发送失败，请稍后重发',
        retryAfter: 60,
      })
    }
  }

  /** 验证邮箱与密码后重发，仅未激活且未禁用的账号可以发送。 */
  async resendActivation(email: string, password: string) {
    const user = await this.identity.activationUser(email, password)
    await this.sendActivation(user.id, user.email)
    return { ok: true }
  }

  /** 原子消费未过期的激活令牌；只更新邮箱验证状态，不能解除管理员禁用。 */
  async activateEmail(token: string) {
    if (!token || token.length > 256) throw new BadRequestException('激活链接无效或已过期')
    const digest = hash(token)
    const candidate = await this.activations.candidate(digest)
    if (!candidate) throw new BadRequestException('激活链接无效或已过期')
    if (!(await this.activations.consume(candidate, digest)))
      throw new BadRequestException('激活链接无效或已过期')
    return { ok: true }
  }

  /** 验证凭据并返回会话 Token；明文 Token 仅交给 Controller 写入 HttpOnly Cookie。 */
  async login(email: string, password: string) {
    return this.identity.login(email, password)
  }

  /** 修改密码时撤销既有会话，要求用户重新登录。 */
  async changePassword(req: Request, currentPassword: string, newPassword: string) {
    await this.identity.changePassword(req, currentPassword, newPassword)
  }

  /** 退出当前会话。 */
  async logout(req: Request) {
    await this.identity.logOut(req)
  }

  /** 查询当前用户，强制改密及会话校验继续由 Identity 处理。 */
  async currentUser(req: Request) {
    const user = await this.identity.requireUser(req)
    return {
      id: user.id,
      email: user.email,
      role: user.role,
      status: user.status,
      passwordChangeRequired: user.passwordChangeRequired,
    }
  }
}
