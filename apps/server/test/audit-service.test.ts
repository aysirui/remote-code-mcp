import { Logger } from '@nestjs/common'

import type { DatabaseService } from '../src/infrastructure/database/database.service'
import { OperationAuditRepository } from '../src/modules/audit/operation/operation.repository'
import { OperationAuditService } from '../src/modules/audit/operation/operation.service'
import { SecurityAuditRepository } from '../src/modules/audit/security/security.repository'
import { SecurityAuditService } from '../src/modules/audit/security/security.service'

test('操作审计写入失败不改变执行结果，安全审计写入失败保持向调用者传播', async () => {
  const failure = new Error('private database detail')
  const values = jest.fn().mockRejectedValue(failure)
  const db = { db: { insert: () => ({ values }) } } as unknown as DatabaseService
  const operation = new OperationAuditService(new OperationAuditRepository(db))
  const security = new SecurityAuditService(new SecurityAuditRepository(db))
  const logger = jest.spyOn(Logger, 'error').mockImplementation(() => {})
  try {
    await expect(
      operation.record({
        operationId: 'request',
        userId: 'user',
        workspaceId: 'workspace',
        clientId: 'client',
        toolName: 'file_read',
        operationType: 'file',
        status: 'success',
        durationMs: 1,
      }),
    ).resolves.toBeUndefined()
    expect(logger).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'audit.write_failed',
        requestId: 'request',
        errorType: 'Error',
      }),
      'OperationAudit',
    )
    expect(JSON.stringify(logger.mock.calls)).not.toContain('private database detail')
    await expect(
      security.record({
        actorType: 'admin',
        actorId: 'admin',
        eventType: 'device.revoke',
        result: 'success',
      }),
    ).rejects.toBe(failure)
  } finally {
    logger.mockRestore()
  }
})
test('两类审计服务只持久化允许字段，忽略运行时附加正文', async () => {
  const values = jest.fn().mockResolvedValue(undefined)
  const db = { db: { insert: () => ({ values }) } } as unknown as DatabaseService
  const operation = new OperationAuditService(new OperationAuditRepository(db))
  const security = new SecurityAuditService(new SecurityAuditRepository(db))
  const metadata = { payload: 'private content', output: 'private output', raw: 'private raw' }
  await operation.record({
    ...metadata,
    operationId: 'request',
    userId: 'user',
    workspaceId: 'workspace',
    clientId: 'client',
    toolName: 'file_read',
    operationType: 'file',
    status: 'success',
    durationMs: 1,
  })
  await security.record({
    ...metadata,
    actorType: 'user',
    actorId: 'user',
    eventType: 'settings.update',
    result: 'success',
  })
  expect(values).toHaveBeenCalledTimes(2)
  for (const [record] of values.mock.calls) {
    expect(record).not.toHaveProperty('payload')
    expect(record).not.toHaveProperty('output')
    expect(record).not.toHaveProperty('raw')
  }
})
