import { BadRequestException, NotFoundException } from '@nestjs/common'

import {
  DEFAULT_SETTINGS,
  gitOperationTimeoutMs,
  gitPreparationTimeoutMs,
  gitRpcTimeoutMs,
  McpToolInputs,
  resolveRuntimeSettings,
  RPC_MESSAGE_LIMIT_BYTES,
  rpcErrorCategory,
  RpcRuntimeSettingsSchema,
  RuntimeSettingsOverrideSchema,
} from '@rcm/protocol'

import type { AccountRepository } from '../src/modules/account/account.repository'
import { AccountService } from '../src/modules/account/account.service'
import { SecurityAuditService } from '../src/modules/audit/security/security.service'
import type { DeviceConnections } from '../src/modules/device/connection/registry'

test('配置继承按系统、用户、工作区逐项覆盖，且不修改系统默认值', () => {
  const settings = resolveRuntimeSettings(
    { commandTimeoutMs: 120_000, searchMaxPaths: 10_000 },
    { commandTimeoutMs: 300_000 },
  )
  expect(settings).toMatchObject({
    commandTimeoutMs: 300_000,
    searchMaxPaths: 10_000,
    fileBinaryLimitBytes: 64 * 1024 * 1024,
  })
  expect(DEFAULT_SETTINGS.commandTimeoutMs).toBe(60_000)
  expect(resolveRuntimeSettings({}, {})).toEqual(DEFAULT_SETTINGS)
  expect(RuntimeSettingsOverrideSchema.safeParse({ commandTimeoutMs: 1 }).success).toBe(false)
  expect(RuntimeSettingsOverrideSchema.safeParse({ disableApproval: true }).success).toBe(false)
  expect(RpcRuntimeSettingsSchema.parse({ commandTimeoutMs: 90_000, futureField: 1 })).toEqual({
    ...DEFAULT_SETTINGS,
    commandTimeoutMs: 90_000,
  })
})

test('Git 五类执行超时独立配置，远程 RPC 预留审批及校验预算', () => {
  expect(DEFAULT_SETTINGS).toMatchObject({
    gitReadTimeoutMs: 30000,
    gitAddTimeoutMs: 60000,
    gitCommitTimeoutMs: 60000,
    gitMutationTimeoutMs: 60000,
    gitRemoteTimeoutMs: 180000,
  })
  const settings = resolveRuntimeSettings(
    { gitReadTimeoutMs: 20000, gitCommitTimeoutMs: 50000 },
    {
      gitAddTimeoutMs: 40000,
      gitMutationTimeoutMs: 90000,
      gitRemoteTimeoutMs: 600000,
      rpcTimeoutMs: 30000,
      approvalTimeoutMs: 60000,
    },
  )
  expect(gitOperationTimeoutMs('git.status', settings)).toBe(20000)
  expect(gitOperationTimeoutMs('git.add', settings)).toBe(40000)
  expect(gitOperationTimeoutMs('git.commit', settings)).toBe(50000)
  expect(gitOperationTimeoutMs('git.restore', settings)).toBe(90000)
  expect(gitOperationTimeoutMs('git.switch', settings)).toBe(90000)
  expect(gitOperationTimeoutMs('git.pull', settings)).toBe(600000)
  expect(gitOperationTimeoutMs('git.push', settings)).toBe(600000)
  expect(gitPreparationTimeoutMs('git.pull', settings)).toBe(90000)
  expect(gitRpcTimeoutMs('git.pull', settings)).toBeGreaterThan(
    settings.approvalTimeoutMs + settings.gitRemoteTimeoutMs,
  )
  expect(RuntimeSettingsOverrideSchema.safeParse({ gitRemoteTimeoutMs: 600001 }).success).toBe(
    false,
  )
  expect(RpcRuntimeSettingsSchema.parse({ gitCommitTimeoutMs: 20000 }).gitRemoteTimeoutMs).toBe(
    180000,
  )
  expect(rpcErrorCategory('GIT_OPERATION_TIMEOUT')).toBe('resource')
})

test('工作区配置仅允许所属用户修改，非法配置不持久化或审计', async () => {
  const repository = {
    settings: jest.fn(async (userId: string, workspaceId?: string) =>
      userId === 'owner' && workspaceId === 'workspace'
        ? { user: { commandTimeoutMs: 120_000 }, workspace: { searchMaxResults: 50 } }
        : undefined,
    ),
    saveSettings: jest.fn(),
  }
  const store = { record: jest.fn() }
  const service = new AccountService(
    store as unknown as SecurityAuditService,
    {} as DeviceConnections,
    repository as unknown as AccountRepository,
    {} as never,
    {} as never,
  )
  await expect(service.settings('owner', 'workspace')).resolves.toMatchObject({
    inherited: { commandTimeoutMs: 120_000 },
    effective: { commandTimeoutMs: 120_000, searchMaxResults: 50 },
    overrides: { searchMaxResults: 50 },
  })
  await expect(service.saveSettings('other', {}, 'workspace')).rejects.toThrow(NotFoundException)
  await expect(service.saveSettings('owner', { commandTimeoutMs: 0 }, 'workspace')).rejects.toThrow(
    BadRequestException,
  )
  expect(repository.saveSettings).not.toHaveBeenCalled()
  expect(store.record).not.toHaveBeenCalled()
  await service.saveSettings('owner', {}, 'workspace')
  expect(repository.saveSettings).toHaveBeenCalledWith('owner', {}, 'workspace')
  expect(store.record).toHaveBeenCalledWith(
    expect.objectContaining({
      actorId: 'owner',
      resourceId: 'workspace',
      eventType: 'settings.update',
    }),
  )
})

test('容量上限允许向上配置，且最大文本 JSON 转义后仍符合 RPC 容量', () => {
  const limits = {
    fileTextLimitBytes: 2 * 1024 * 1024,
    searchMaxFileBytes: 4 * 1024 * 1024,
    gitDiffLimitBytes: 2 * 1024 * 1024,
    gitStatusLimitBytes: 1024 * 1024,
  }
  expect(RuntimeSettingsOverrideSchema.parse(limits)).toEqual(limits)
  for (const [key, value] of Object.entries(limits)) {
    expect(RuntimeSettingsOverrideSchema.safeParse({ [key]: value + 1 }).success).toBe(false)
  }
  expect(DEFAULT_SETTINGS.fileTextLimitBytes).toBe(512 * 1024)
  const content = '\u0001'.repeat(limits.fileTextLimitBytes)
  expect(
    McpToolInputs['file.write'].safeParse({ workspaceId: 'workspace', path: 'large.txt', content })
      .success,
  ).toBe(true)
  expect(
    McpToolInputs['file.write'].safeParse({
      workspaceId: 'workspace',
      path: 'large.txt',
      content: content + 'a',
    }).success,
  ).toBe(false)
  expect(
    Buffer.byteLength(
      JSON.stringify({
        kind: 'request',
        payload: { content },
        settings: resolveRuntimeSettings(limits),
      }),
    ),
  ).toBeLessThan(RPC_MESSAGE_LIMIT_BYTES)
})
