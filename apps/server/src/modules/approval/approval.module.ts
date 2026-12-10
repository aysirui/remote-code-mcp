import { Module } from '@nestjs/common'

import { NotificationModule } from '../notification/notification.module'

import { ApprovalService } from './routing/approval.service'

@Module({ imports: [NotificationModule], providers: [ApprovalService], exports: [ApprovalService] })
export class ApprovalModule {}
