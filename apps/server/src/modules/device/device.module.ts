import { Module } from '@nestjs/common'

import { ApprovalModule } from '../approval/approval.module'
import { AuditModule } from '../audit/audit.module'
import { NotificationModule } from '../notification/notification.module'

import { DeviceAuthenticationRepository } from './connection/authentication.repository'
import { DeviceAuthenticationService } from './connection/authentication.service'
import { DeviceConnections } from './connection/registry'
import { FileTransferService } from './file-transfer/file-transfer.service'
import { DeviceNotificationRepository } from './notifications/notification.repository'
import { DeviceNotifications } from './notifications/notification.service'
import { PairingController } from './pairing/pairing.controller'
import { PairingRepository } from './pairing/pairing.repository'
import { PairingService } from './pairing/pairing.service'
import { DeviceQueryRepository } from './query/query.repository'
import { DeviceQueryService } from './query/query.service'
import { RpcAuthorizationRepository } from './rpc/authorization.repository'
import { RpcAuthorizationService } from './rpc/authorization.service'
import { DeviceRpcPending } from './rpc/pending'
import { DeviceRpcService } from './rpc/rpc.service'
import { DeviceMessageDispatch } from './transport/dispatch'
import { DeviceWebSocketService } from './transport/websocket.service'
import { WorkspaceSynchronizationRepository } from './workspace/synchronization.repository'
import { WorkspaceSynchronizationService } from './workspace/synchronization.service'

@Module({
  imports: [AuditModule, ApprovalModule, NotificationModule],
  controllers: [PairingController],
  providers: [
    DeviceAuthenticationService,
    RpcAuthorizationService,
    WorkspaceSynchronizationService,
    DeviceQueryService,
    DeviceQueryRepository,
    DeviceNotificationRepository,
    WorkspaceSynchronizationRepository,
    RpcAuthorizationRepository,
    DeviceAuthenticationRepository,
    DeviceConnections,
    DeviceNotifications,
    DeviceRpcPending,
    DeviceRpcService,
    DeviceMessageDispatch,
    DeviceWebSocketService,
    FileTransferService,
    PairingRepository,
    PairingService,
  ],
  exports: [
    DeviceQueryService,
    DeviceConnections,
    DeviceNotifications,
    DeviceRpcService,
    FileTransferService,
  ],
})
export class DeviceModule {}
