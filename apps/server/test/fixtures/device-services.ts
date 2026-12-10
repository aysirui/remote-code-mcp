import type { HttpAdapterHost } from '@nestjs/core'

import type { DatabaseService } from '../../src/infrastructure/database/database.service'
import { ApprovalService } from '../../src/modules/approval/routing/approval.service'
import { OperationAuditRepository } from '../../src/modules/audit/operation/operation.repository'
import { OperationAuditService } from '../../src/modules/audit/operation/operation.service'
import { DeviceAuthenticationRepository } from '../../src/modules/device/connection/authentication.repository'
import { DeviceAuthenticationService } from '../../src/modules/device/connection/authentication.service'
import { DeviceConnections } from '../../src/modules/device/connection/registry'
import { FileTransferService } from '../../src/modules/device/file-transfer/file-transfer.service'
import { DeviceNotificationRepository } from '../../src/modules/device/notifications/notification.repository'
import { DeviceNotifications } from '../../src/modules/device/notifications/notification.service'
import { DeviceQueryRepository } from '../../src/modules/device/query/query.repository'
import { DeviceQueryService } from '../../src/modules/device/query/query.service'
import { RpcAuthorizationRepository } from '../../src/modules/device/rpc/authorization.repository'
import { RpcAuthorizationService } from '../../src/modules/device/rpc/authorization.service'
import { DeviceRpcPending } from '../../src/modules/device/rpc/pending'
import { DeviceRpcService } from '../../src/modules/device/rpc/rpc.service'
import { DeviceMessageDispatch } from '../../src/modules/device/transport/dispatch'
import { DeviceWebSocketService } from '../../src/modules/device/transport/websocket.service'
import { WorkspaceSynchronizationRepository } from '../../src/modules/device/workspace/synchronization.repository'
import { WorkspaceSynchronizationService } from '../../src/modules/device/workspace/synchronization.service'
import { BotBindingRepository } from '../../src/modules/notification/channels/bot/binding.repository'
import { BotBindingService } from '../../src/modules/notification/channels/bot/binding.service'
import { BotCardService } from '../../src/modules/notification/channels/bot/card.service'
import { BotLifecycleService } from '../../src/modules/notification/channels/bot/lifecycle.service'
import { BotRegistry } from '../../src/modules/notification/channels/bot/registry'
import { BotResultService } from '../../src/modules/notification/channels/bot/result.service'

/** 测试使用生产服务的同一装配关系，各领域共享原始连接及审批状态。 */
export function createBotServices(store: DatabaseService) {
  const registry = new BotRegistry()
  const bindings = new BotBindingService(new BotBindingRepository(store), registry)
  const cards = new BotCardService(registry, bindings)
  const lifecycle = new BotLifecycleService(registry, bindings, cards)
  const results = new BotResultService(registry, bindings)
  return { registry, bindings, cards, lifecycle, results }
}

type ChannelMocks = Partial<
  Pick<BotBindingService, 'recipients' | 'isCurrent'> &
    Pick<BotCardService, 'deliver' | 'close'> &
    Pick<BotResultService, 'notifyCommandResult' | 'notifyGitResult' | 'notifyTaskResult'>
>
export function createDeviceServices(
  store: DatabaseService,
  adapter?: HttpAdapterHost,
  mocks: ChannelMocks = {},
) {
  const nextRow = (store as unknown as { nextRow?: () => Promise<unknown> }).nextRow
  if (nextRow) {
    // Tests with queued rows model the driver's single-row query result at limit(1).
    const original = store.db.select.bind(store.db)
    store.db.select = ((...args: unknown[]) => {
      const query = (
        original as unknown as (...a: unknown[]) => { limit: (n: number) => Promise<unknown[]> }
      )(...args)
      // Most integration fixtures expose their chain as a single object.
      query.limit = async () => {
        const row = await nextRow()
        return row === undefined ? [] : [row]
      }
      return query
    }) as unknown as typeof store.db.select
  }
  const bots = createBotServices(store)
  const bindings = bots.bindings
  const cards = bots.cards
  const results = bots.results
  if (mocks.recipients) bindings.recipients = mocks.recipients
  if (mocks.isCurrent) bindings.isCurrent = mocks.isCurrent
  if (mocks.deliver) cards.deliver = mocks.deliver
  if (mocks.close) cards.close = mocks.close
  if (mocks.notifyCommandResult) results.notifyCommandResult = mocks.notifyCommandResult
  if (mocks.notifyGitResult) results.notifyGitResult = mocks.notifyGitResult
  if (mocks.notifyTaskResult) results.notifyTaskResult = mocks.notifyTaskResult
  const connections = new DeviceConnections()
  const notifications = new DeviceNotifications(new DeviceNotificationRepository(store))
  const pending = new DeviceRpcPending()
  const approvals = new ApprovalService(bindings, cards)
  const dispatch = new DeviceMessageDispatch(
    new WorkspaceSynchronizationService(new WorkspaceSynchronizationRepository(store)),
    connections,
    pending,
    approvals,
    notifications,
  )
  const websocket = new DeviceWebSocketService(
    new DeviceAuthenticationService(new DeviceAuthenticationRepository(store)),
    connections,
    dispatch,
    adapter,
  )
  const authorization = new RpcAuthorizationService(new RpcAuthorizationRepository(store))
  const audit = new OperationAuditService(new OperationAuditRepository(store))
  // RPC 集成测试在审计服务边界观察原有执行元数据；专门审计测试验证真实持久化和脱敏。
  const record = (store as unknown as { recordOperation?: OperationAuditService['record'] })
    .recordOperation
  if (record) audit.record = record
  const rpc = new DeviceRpcService(
    authorization,
    connections,
    pending,
    approvals,
    bindings,
    results,
    audit,
  )
  const transfers = new FileTransferService(authorization, connections, rpc)
  const deviceQuery = new DeviceQueryService(new DeviceQueryRepository(store), connections)
  return {
    store,
    connections,
    notifications,
    pending,
    approvals,
    dispatch,
    websocket,
    rpc,
    transfers,
    deviceQuery,
    audit,
    bots,
  }
}
