import { MySqlDialect } from 'drizzle-orm/mysql-core'

import { McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { ApprovalRecipient } from '../src/modules/notification/channels/bot/types'
import { TaskResultRepository } from '../src/modules/task/task-result.repository'
import { TaskResultService } from '../src/modules/task/task-result.service'

import { createBotServices } from './fixtures/device-services'

const report = McpToolInputs['task.report_result'].parse({
  workspaceIds: ['workspace-b', 'workspace-a'],
  title: '完成代码重构',
  status: 'partial',
  summary: '代码已调整，仍有验收未完成',
  completed: ['替换旧工具'],
  checks: [
    { name: '类型检查', status: 'passed' },
    { name: '测试', status: 'failed', detail: '审批用例失败' },
    { name: '构建', status: 'skipped' },
  ],
  issues: ['尚未部署'],
})

const recipient = (channel: ApprovalRecipient['channel']): ApprovalRecipient => ({
  channel,
  userId: 'owner',
  appId: 'app',
  platformUserId: 'private-user',
  revision: 'revision',
  enabled: true,
})

/** 模拟真实归属查询及各渠道结果，不依赖 Runtime、命令权限或审计表。 */
function fixture(native = false) {
  const rows = [
    { id: 'workspace-a', name: '项目 A', device: '离线设备', deviceId: 'device-a' },
    { id: 'workspace-b', name: '项目 B', device: '设备 B', deviceId: 'device-b' },
  ]
  const where = jest.fn(async (_filter: unknown) => rows)
  const innerJoin = jest.fn((_table: unknown, _filter: unknown) => ({ where }))
  const store = { db: { select: () => ({ from: () => ({ innerJoin }) }) }, logOperation: jest.fn() }
  const recipients = jest.fn().mockResolvedValue([recipient('dingtalk')])
  const notifyTaskResult = jest.fn().mockResolvedValue(true)
  const task = jest.fn().mockResolvedValue({ channel: 'runtime:device', status: 'sent' })
  const service = new TaskResultService(
    new TaskResultRepository(store as never),
    { recipients } as never,
    { notifyTaskResult } as never,
    native ? ({ task } as never) : undefined,
  )
  return { service, rows, where, innerJoin, store, recipients, notifyTaskResult, task }
}

test('离线工作区报告按真实授权归属查询，发送完整任务与验收摘要，不写命令审计', async () => {
  const f = fixture()
  const result = await f.service.report('owner', 'client', report)
  expect(McpToolOutputs['task.report_result'].parse(result)).toMatchObject({
    status: 'sent',
    deliveries: [{ channel: 'dingtalk', status: 'sent' }],
  })
  const dialect = new MySqlDialect()
  expect(dialect.sqlToQuery(f.where.mock.calls[0][0] as never).params).toEqual(
    expect.arrayContaining(['owner', true, 'workspace-a', 'workspace-b']),
  )
  expect(dialect.sqlToQuery(f.innerJoin.mock.calls[0][1] as never).params).toEqual(
    expect.arrayContaining(['owner', 'active']),
  )
  expect(f.notifyTaskResult).toHaveBeenCalledWith(
    recipient('dingtalk'),
    'RCM 任务结果通知',
    expect.stringContaining('1 项通过，1 项未通过，1 项未执行'),
  )
  const body = f.notifyTaskResult.mock.calls[0][2] as string
  for (const text of [
    '任务状态：部分完成',
    '项目 A（离线设备）',
    '项目 B（设备 B）',
    '替换旧工具',
    '[未通过] 测试：审批用例失败',
    '[未执行] 构建',
    '尚未部署',
    '非 Server 独立核验',
  ]) {
    expect(body).toContain(text)
  }
  expect(f.store.logOperation).not.toHaveBeenCalled()
})

test.each([
  ['success', '已完成'],
  ['partial', '部分完成'],
  ['failed', '失败'],
  ['cancelled', '已中止'],
] as const)('无命令或验收记录也可报告 %s', async (status, label) => {
  const f = fixture()
  await expect(
    f.service.report('owner', 'client', {
      workspaceIds: report.workspaceIds,
      title: '代码分析',
      status,
      summary: '实际分析结果',
    }),
  ).resolves.toMatchObject({ status: 'sent' })
  expect(f.notifyTaskResult).toHaveBeenCalledWith(
    recipient('dingtalk'),
    'RCM 任务结果通知',
    expect.not.stringContaining('最终验收：'),
  )
  expect(f.notifyTaskResult.mock.calls[0][2]).toContain('任务状态：' + label)
})

test('跨工作区任一授权无效时整份报告拒绝，不发送通知', async () => {
  const f = fixture()
  f.where.mockResolvedValueOnce([f.rows[0]])
  await expect(f.service.report('owner', 'client', report)).rejects.toThrow('WORKSPACE_NOT_FOUND')
  expect(f.notifyTaskResult).not.toHaveBeenCalled()
})

test('相同报告并发和工作区顺序变化仅投递一次，返回原投递状态', async () => {
  const f = fixture()
  const first = f.service.report('owner', 'client', report)
  const second = f.service.report('owner', 'client', {
    ...report,
    workspaceIds: ['workspace-a', 'workspace-b', 'workspace-a'],
  })
  const results = await Promise.all([first, second])
  expect(results.map((item) => item.status).sort()).toEqual(['duplicate', 'sent'])
  expect(results[0].reportId).toBe(results[1].reportId)
  expect(results[0].deliveries).toEqual(results[1].deliveries)
  expect(f.notifyTaskResult).toHaveBeenCalledTimes(1)
})

test('渠道部分失败和不确定返回实际状态，不自动重试', async () => {
  const f = fixture()
  f.recipients.mockResolvedValue([recipient('dingtalk'), recipient('feishu'), recipient('wecom')])
  f.notifyTaskResult
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false)
    .mockRejectedValueOnce(Error('private-platform-error'))
  const result = await f.service.report('owner', 'client', report)
  expect(result).toMatchObject({
    status: 'partial',
    deliveries: [
      { channel: 'dingtalk', status: 'sent' },
      { channel: 'feishu', status: 'failed', errorCode: 'CHANNEL_UNAVAILABLE' },
      { channel: 'wecom', status: 'unknown', errorCode: 'DELIVERY_UNCONFIRMED' },
    ],
  })
  expect(JSON.stringify(result)).not.toContain('private-platform-error')
  expect(await f.service.report('owner', 'client', report)).toMatchObject({
    status: 'duplicate',
    deliveries: result.deliveries,
  })
  expect(f.notifyTaskResult).toHaveBeenCalledTimes(3)
})

test('没有渠道不声称送达，绑定后可重新提交', async () => {
  const f = fixture()
  f.recipients.mockResolvedValueOnce([])
  expect(await f.service.report('owner', 'client', report)).toMatchObject({
    status: 'no_recipients',
    deliveries: [],
  })
  expect(await f.service.report('owner', 'client', report)).toMatchObject({ status: 'sent' })
})

test('单个渠道超时返回不确定，不因重试产生重复消息', async () => {
  jest.useFakeTimers()
  try {
    const f = fixture()
    f.notifyTaskResult.mockImplementation(() => new Promise(() => {}))
    const pending = f.service.report('owner', 'client', report)
    await jest.advanceTimersByTimeAsync(8000)
    const result = await pending
    expect(result).toMatchObject({
      status: 'failed',
      deliveries: [{ channel: 'dingtalk', status: 'unknown', errorCode: 'DELIVERY_TIMEOUT' }],
    })
    expect(await f.service.report('owner', 'client', report)).toMatchObject({
      status: 'duplicate',
      deliveries: result.deliveries,
    })
    expect(f.notifyTaskResult).toHaveBeenCalledTimes(1)
  } finally {
    jest.useRealTimers()
  }
})

test('限频按账号而非客户端，超长报告不截断验收项', async () => {
  const f = fixture()
  await expect(
    f.service.report('owner', 'client', {
      ...report,
      completed: Array(10).fill('中'.repeat(160)),
      issues: Array(10).fill('中'.repeat(160)),
    }),
  ).rejects.toThrow('TASK_REPORT_TOO_LONG')
  for (let index = 0; index < 10; index++) {
    await f.service.report('owner', 'client', { ...report, title: '任务 ' + index })
  }
  await expect(
    f.service.report('owner', 'other-client', { ...report, title: '超频任务' }),
  ).rejects.toThrow('TASK_REPORT_RATE_LIMITED')
  expect(f.notifyTaskResult).toHaveBeenCalledTimes(10)
})

test('任务通知只发给仍有效的个人绑定，普通文本无审批动作', async () => {
  const service = createBotServices({} as never)
  const send = jest.fn().mockResolvedValue(undefined)
  Object.assign(service.registry, {
    manager: { get: () => ({ isConnected: () => true }), messages: { send } },
  })
  const current = jest
    .spyOn(service.bindings, 'isCurrent')
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true)
  expect(
    await service.results.notifyTaskResult(recipient('dingtalk'), 'RCM 任务结果通知', '结果摘要'),
  ).toBe(false)
  expect(send).not.toHaveBeenCalled()
  expect(
    await service.results.notifyTaskResult(recipient('dingtalk'), 'RCM 任务结果通知', '结果摘要'),
  ).toBe(true)
  expect(send).toHaveBeenCalledWith(
    { botId: 'dingtalk', userId: 'private-user' },
    'RCM 任务结果通知\n结果摘要',
  )
  expect(current).toHaveBeenCalledTimes(2)
})

test('所有任务状态在 Bot 和 Runtime 渠道使用同一标题，并在正文区分状态', async () => {
  const f = fixture(true)
  for (const [status, label] of [
    ['success', '已完成'],
    ['partial', '部分完成'],
    ['failed', '失败'],
    ['cancelled', '已中止'],
  ] as const) {
    const result = await f.service.report('owner', 'client', { ...report, status })
    expect(result.status).toBe('sent')
    expect(f.notifyTaskResult).toHaveBeenLastCalledWith(
      recipient('dingtalk'),
      'RCM 任务结果通知',
      expect.stringContaining('任务状态：' + label),
    )
    expect(f.task).toHaveBeenCalledWith(
      'device-a',
      'RCM 任务结果通知',
      expect.stringContaining('任务状态：' + label),
    )
    expect(f.task).toHaveBeenCalledWith(
      'device-b',
      'RCM 任务结果通知',
      expect.stringContaining('任务状态：' + label),
    )
  }
  expect(f.notifyTaskResult).toHaveBeenCalledTimes(4)
  expect(f.task).toHaveBeenCalledTimes(8)
})
