import { Module } from '@nestjs/common'

import { DeviceModule } from '../device/device.module'

import { TaskResultService } from './task-result.service'

/** 任务结果仅由 Server 投递，不依赖 Runtime 在线或命令执行权限。 */
@Module({
  imports: [DeviceModule],
  providers: [TaskResultService],
  exports: [TaskResultService],
})
export class TaskModule {}
