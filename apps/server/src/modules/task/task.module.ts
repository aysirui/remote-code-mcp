import { Module } from '@nestjs/common'

import { DeviceModule } from '../device/device.module'
import { NotificationModule } from '../notification/notification.module'

import { TaskResultRepository } from './task-result.repository'
import { TaskResultService } from './task-result.service'

/** 任务结果仅由 Server 投递，不依赖 Runtime 在线或命令执行权限。 */
@Module({
  imports: [DeviceModule, NotificationModule],
  providers: [TaskResultRepository, TaskResultService],
  exports: [TaskResultService],
})
export class TaskModule {}
