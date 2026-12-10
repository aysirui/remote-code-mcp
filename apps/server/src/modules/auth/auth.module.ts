import { Module } from '@nestjs/common'

import { MailModule } from '../mail/mail.module'

import { ActivationRepository } from './activation.repository'
import { AuthController } from './auth.controller'
import { AuthService } from './auth.service'

/** auth 领域 HTTP 接口模块；共享依赖由全局 CoreModule 提供。 */
@Module({
  imports: [MailModule],
  controllers: [AuthController],
  providers: [ActivationRepository, AuthService],
})
export class AuthModule {}
