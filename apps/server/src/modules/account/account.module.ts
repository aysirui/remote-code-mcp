import { Module } from '@nestjs/common'

import { AuditModule } from '../audit/audit.module'
import { DeviceModule } from '../device/device.module'
import { NotificationModule } from '../notification/notification.module'

import { AccountController } from './account.controller'
import { AccountRepository } from './account.repository'
import { AccountService } from './account.service'

/** account 领域 HTTP 接口模块；身份与数据库服务全局共享，设备在线状态由 DeviceModule 提供。 */
@Module({
  imports: [AuditModule, DeviceModule, NotificationModule],
  controllers: [AccountController],
  providers: [AccountRepository, AccountService],
})
export class AccountModule {}
