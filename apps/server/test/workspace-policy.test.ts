import 'reflect-metadata'

import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { NestFactory } from '@nestjs/core'

import type { Request } from 'express'
import { WebSocket } from 'ws'

import { COMMAND_RPC_TIMEOUT_MS, RPC_APPROVAL_TIMEOUT_MS, type RpcRequest } from '@rcm/protocol'

import { Store } from '../src/infrastructure/database/store'
import { AccountController } from '../src/modules/account/account.controller'
import { AccountRepository } from '../src/modules/account/account.repository'
import { AccountService } from '../src/modules/account/account.service'
import { Identity } from '../src/modules/core/identity'
import { ApprovalChannelService } from '../src/modules/device/approval-channel.service'
import { DeviceHub } from '../src/modules/device/device-hub'

const workspace = {
  id: '7ea14392-437e-40db-a10d-9261d7814f87',
  deviceId: 'device',
  userId: 'owner',
  name: '测试工作区',
  localEnabled: true,

  localFileReadPolicy: 'allow',
  localFileWritePolicy: 'allow',
  localGitReadPolicy: 'approval',
  localGitWritePolicy: 'approval',
  localCommandPolicy: 'deny',
}

/** 查询替身只提供数据库结果，权限计算和请求转发仍调用真实代码。 */
function database(rows = [workspace]) {
  const query = {
    from: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(rows).then(resolve),
  }
  return { select: jest.fn(() => query) }
}

test.each([true, false])('云端展示本地启用=%s及同步的五类权限', async (enabled) => {
  const identity = { requireUser: jest.fn().mockResolvedValue({ id: 'owner' }) }
  const store = { db: database([{ ...workspace, localEnabled: enabled }]) }
  const controller = new AccountController(
    identity as unknown as Identity,
    new AccountService(
      store as unknown as Store,
      {} as DeviceHub,
      new AccountRepository(store as unknown as Store),
    ),
    {} as never,
  )
  const request = {} as Request
  await expect(controller.workspaces(request)).resolves.toEqual([
    {
      id: workspace.id,
      deviceId: 'device',
      name: '测试工作区',
      enabled,
      policies: {
        fileRead: 'allow',
        fileWrite: 'allow',
        gitRead: 'approval',
        gitWrite: 'approval',
        command: 'deny',
      },
    },
  ])
  expect(identity.requireUser).toHaveBeenCalledWith(request)
})

test('云端工作区接口只读，修改策略或停用的请求返回 404', async () => {
  const app = await NestFactory.create(
    {
      module: class TestModule {},
      controllers: [AccountController],
      providers: [
        {
          provide: Identity,
          useValue: { requireUser: jest.fn().mockResolvedValue({ id: 'owner' }) },
        },
        { provide: Store, useValue: { db: database() } },
        { provide: DeviceHub, useValue: {} },
        { provide: ApprovalChannelService, useValue: {} },
        AccountRepository,
        AccountService,
      ],
    },
    { logger: false },
  )
  try {
    await app.listen(0, '127.0.0.1')
    const base = await app.getUrl()
    const read = await fetch(base + '/api/me/workspaces')
    expect(read.status).toBe(200)
    expect(await read.json()).toEqual([
      expect.objectContaining({
        policies: {
          fileRead: 'allow',
          fileWrite: 'allow',
          gitRead: 'approval',
          gitWrite: 'approval',
          command: 'deny',
        },
      }),
    ])
    const update = await fetch(base + '/api/me/workspaces/' + workspace.id, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false, policies: { fileWrite: 'deny' } }),
    })
    expect(update.status).toBe(404)
  } finally {
    await app.close()
  }
})

test('Server 转发工具请求不附加云端审批，本地只读权限仍生效', async () => {
  const device = { id: 'device', userId: 'owner', status: 'active' }
  const store = {
    db: database(),
    one: jest
      .fn()
      .mockResolvedValueOnce({ deviceId: 'device', revokedAt: null })
      .mockResolvedValueOnce(device)
      .mockResolvedValueOnce({ id: 'owner', status: 'active' }),
    logOperation: jest.fn().mockResolvedValue(undefined),
  }
  const hub = new DeviceHub(store as unknown as Store)
  const server = createServer()
  hub.attach(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const client = new WebSocket(
    `ws://127.0.0.1:${(server.address() as AddressInfo).port}/agent/connect`,
    { headers: { Authorization: 'Bearer test' } },
  )
  try {
    await once(client, 'open')
    const requests: RpcRequest[] = []
    const commandResult = {
      command: 'build',
      exitCode: null,
      output: '不可入库的命令输出',
      truncated: true,
    }
    client.on('message', (raw) => {
      const request = JSON.parse(raw.toString()) as RpcRequest
      requests.push(request)
      const command = request.operation === 'command.run'
      client.send(
        JSON.stringify({
          kind: 'response',
          id: request.id,
          success: !command,
          data: command ? commandResult : { done: true },
          error: command ? { code: 'COMMAND_TIMEOUT', message: '不可入库的原始异常' } : undefined,
          commandAudit: { executable: 'pnpm', args: ['run', 'build'] },
        }),
      )
    })
    // 允许及审批请求都交给 Runtime，由本地执行审批。
    for (const policy of ['allow', 'approval']) {
      store.one
        .mockResolvedValueOnce({ ...workspace, localFileWritePolicy: policy })
        .mockResolvedValueOnce(device)
        .mockResolvedValueOnce(undefined)
      await expect(
        hub.execute('owner', 'ai-client', workspace.id, 'file.write', {
          path: 'sample.txt',
          content: '更新',
        }),
      ).resolves.toEqual({ done: true })
    }
    expect(requests).toHaveLength(2)
    for (const [record] of store.logOperation.mock.calls) {
      expect(record.commandAudit).toBeUndefined()
    }
    store.one
      .mockResolvedValueOnce({ ...workspace, localCommandPolicy: 'allow' })
      .mockResolvedValueOnce(device)
      .mockResolvedValueOnce(undefined)
    const beforeCommand = Date.now()
    await expect(
      hub.execute('owner', 'ai-client', workspace.id, 'command.run', { command: 'build' }),
    ).rejects.toMatchObject({
      message: 'COMMAND_TIMEOUT',
      commandResult,
    })
    const commandRequest = requests[2]
    expect(commandRequest.deadlineAt).toBeGreaterThanOrEqual(beforeCommand + COMMAND_RPC_TIMEOUT_MS)
    expect(store.logOperation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        operationId: commandRequest.id,
        toolName: 'command_run',
        status: 'failed',
        errorCode: 'COMMAND_TIMEOUT',
        commandAudit: { executable: 'pnpm', args: ['run', 'build'] },
      }),
    )
    expect(JSON.stringify(store.logOperation.mock.calls)).not.toContain('不可入库')
    for (const request of requests.slice(0, 2)) {
      expect(request).not.toHaveProperty('approvalRequired')
      expect(request).toMatchObject({ workspaceId: workspace.id, operation: 'file.write' })
      expect(request.deadlineAt).toBeLessThanOrEqual(beforeCommand + RPC_APPROVAL_TIMEOUT_MS)
    }
    store.one.mockResolvedValueOnce({ ...workspace, localFileWritePolicy: 'deny' })
    await expect(hub.execute('owner', 'ai-client', workspace.id, 'file.write', {})).rejects.toThrow(
      'PERMISSION_DENIED',
    )
    expect(requests).toHaveLength(3)
  } finally {
    // 握手失败时 close 可能已经触发，避免清理阶段二次等待并掩盖原始错误。
    if (client.readyState !== WebSocket.CLOSED) {
      const closed = new Promise<void>((resolve) => client.once('close', () => resolve()))
      client.terminate()
      await closed
    }
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    )
  }
})
