import 'reflect-metadata'

import { Global, Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'

import { env } from '../src/config/env'
import { DatabaseService } from '../src/infrastructure/database/database.service'
import { ResourceModule } from '../src/infrastructure/resource/resource.module'
import { AccountModule } from '../src/modules/account/account.module'
import { AccountService } from '../src/modules/account/account.service'
import { AdminModule } from '../src/modules/admin/admin.module'
import { ApprovalModule } from '../src/modules/approval/approval.module'
import { ApprovalService } from '../src/modules/approval/routing/approval.service'
import { AuditModule } from '../src/modules/audit/audit.module'
import { OperationAuditRepository } from '../src/modules/audit/operation/operation.repository'
import { OperationAuditService } from '../src/modules/audit/operation/operation.service'
import { SecurityAuditRepository } from '../src/modules/audit/security/security.repository'
import { SecurityAuditService } from '../src/modules/audit/security/security.service'
import { CoreModule } from '../src/modules/core/core.module'
import { DeviceConnections } from '../src/modules/device/connection/registry'
import { DeviceModule } from '../src/modules/device/device.module'
import { FileTransferService } from '../src/modules/device/file-transfer/file-transfer.service'
import { DeviceNotifications } from '../src/modules/device/notifications/notification.service'
import { DeviceRpcPending } from '../src/modules/device/rpc/pending'
import { DeviceRpcService } from '../src/modules/device/rpc/rpc.service'
import { DeviceMessageDispatch } from '../src/modules/device/transport/dispatch'
import { DeviceWebSocketService } from '../src/modules/device/transport/websocket.service'
import { McpModule } from '../src/modules/mcp/mcp.module'
import { BotBindingService } from '../src/modules/notification/channels/bot/binding.service'
import { BotCardService } from '../src/modules/notification/channels/bot/card.service'
import { BotRegistry } from '../src/modules/notification/channels/bot/registry'
import { BotResultService } from '../src/modules/notification/channels/bot/result.service'
import { NotificationModule } from '../src/modules/notification/notification.module'
import { TaskModule } from '../src/modules/task/task.module'
import { TaskResultService } from '../src/modules/task/task-result.service'

@Global()
@Module({ providers: [{ provide: DatabaseService, useValue: {} }], exports: [DatabaseService] })
class TestDatabaseModule {}

test('真实 NestJS 模块装配无循环依赖，连接、RPC、审批及 Bot 注册表均为共享单例', async () => {
  jest.spyOn(env, 'feishuApproval', 'get').mockReturnValue(undefined)
  jest.spyOn(env, 'wecomApproval', 'get').mockReturnValue(undefined)
  jest.spyOn(env, 'dingtalkApproval', 'get').mockReturnValue(undefined)
  const app = await NestFactory.createApplicationContext(
    {
      module: class TestModule {},
      imports: [
        TestDatabaseModule,
        AuditModule,
        ResourceModule,
        CoreModule,
        DeviceModule,
        ApprovalModule,
        NotificationModule,
        AccountModule,
        AdminModule,
        TaskModule,
        McpModule,
      ],
    },
    { logger: false, abortOnError: false },
  )
  try {
    const device = app.select(DeviceModule)
    const notification = app.select(NotificationModule)
    const approval = app.select(ApprovalModule)
    const rpc = device.get(DeviceRpcService, { strict: true })
    const dispatcher = device.get(DeviceMessageDispatch, { strict: true })
    const websocket = device.get(DeviceWebSocketService, { strict: true })
    const connections = device.get(DeviceConnections, { strict: true })
    const pending = device.get(DeviceRpcPending, { strict: true })
    const native = device.get(DeviceNotifications, { strict: true })
    const routes = approval.get(ApprovalService, { strict: true })
    const bindings = notification.get(BotBindingService, { strict: true })
    const cards = notification.get(BotCardService, { strict: true })
    const results = notification.get(BotResultService, { strict: true })
    const registry = notification.get(BotRegistry, { strict: true })
    expect(rpc['connections']).toBe(connections)
    expect(rpc['audit']).toBe(app.get(OperationAuditService))
    expect(app.get(AccountService)['operationAudit']).toBe(app.get(OperationAuditService))
    expect(app.get(AccountService)['securityAudit']).toBe(app.get(SecurityAuditService))
    expect(app.get(OperationAuditRepository)['database']).toBe(app.get(DatabaseService))
    expect(app.get(SecurityAuditRepository)['database']).toBe(app.get(DatabaseService))
    expect(websocket['connections']).toBe(connections)
    expect(websocket['dispatch']).toBe(dispatcher)
    expect(dispatcher['rpc']).toBe(pending)
    expect(rpc['rpc']).toBe(pending)
    expect(dispatcher['approvals']).toBe(routes)
    expect(rpc['approvals']).toBe(routes)
    expect(dispatcher['notifications']).toBe(native)
    expect(rpc['bindings']).toBe(bindings)
    expect(routes['bindings']).toBe(bindings)
    expect(routes['channels']).toBe(cards)
    expect(cards['registry']).toBe(registry)
    expect(bindings['registry']).toBe(registry)
    expect(results['registry']).toBe(registry)
    expect(device.get(FileTransferService, { strict: true })['rpc']).toBe(rpc)
    expect(app.get(AccountService)['notifications']).toBe(native)
    expect(app.get(TaskResultService)['notifications']).toBe(native)
    expect(app.get(TaskResultService)['bindings']).toBe(bindings)
    expect(app.get(TaskResultService)['results']).toBe(results)
  } finally {
    await app.close()
    jest.restoreAllMocks()
  }
})
