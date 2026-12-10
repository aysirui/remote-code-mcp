import { Module } from '@nestjs/common'

import { BotBindingRepository } from './channels/bot/binding.repository'
import { BotBindingService } from './channels/bot/binding.service'
import { BotCardService } from './channels/bot/card.service'
import { BotLifecycleService } from './channels/bot/lifecycle.service'
import { BotRegistry } from './channels/bot/registry'
import { BotResultService } from './channels/bot/result.service'

@Module({
  providers: [
    BotBindingRepository,
    BotRegistry,
    BotBindingService,
    BotCardService,
    BotLifecycleService,
    BotResultService,
  ],
  exports: [BotBindingService, BotCardService, BotResultService],
})
export class NotificationModule {}
