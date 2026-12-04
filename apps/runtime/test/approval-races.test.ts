import type { ApprovalEvent, RpcRequest } from '@rcm/protocol'

import { WriteApprovalQueue } from '../src/requests/write-approvals'
import type { LocalWorkspace } from '../src/workspace/state'

const workspace = (id: string): LocalWorkspace => ({
  id,
  name: '测试工作区',
  root: '/tmp/demo',
  enabled: true,
  policies: {
    fileRead: 'approval',
    fileWrite: 'approval',
    gitRead: 'approval',
    gitWrite: 'approval',
    command: 'allow',
  },
})

const request = (id: string): RpcRequest => ({
  kind: 'request',
  version: 2,
  id: 'request-' + id,
  workspaceId: id,
  operation: 'file.write',
  payload: { path: 'README.md', content: 'hello' },
  deadlineAt: Date.now() + 60000,
})

/** 审批队列只负责当前待处理操作，不负责连接或工作区状态的版本管理。 */
test('工作区撤销只清理对应的待审批请求', async () => {
  const queue = new WriteApprovalQueue()
  const first = queue.request(request('one'), workspace('one'))
  const second = queue.request(request('two'), workspace('two'))
  queue.rejectWorkspace('one')
  expect(queue.list().map((item) => item.workspaceId)).toEqual(['two'])
  await expect(first).resolves.toMatchObject({ approved: false })
  queue.answer(queue.list()[0].id, true)
  await expect(second).resolves.toMatchObject({ approved: true })
})

test('断开连接时取消全部待审批请求', async () => {
  const queue = new WriteApprovalQueue()
  const pending = queue.request(request('one'), workspace('one'))
  queue.cancelAll()
  expect(queue.list()).toHaveLength(0)
  await expect(pending).resolves.toMatchObject({ approved: false })
})

test('飞书可批准写入，但通知不发送文件正文，决定仅结算一次', async () => {
  const queue = new WriteApprovalQueue()
  const events: ApprovalEvent[] = []
  const req = { ...request('one'), notifyApproval: true as const }
  const pending = queue.request(req, workspace('one'), (event) => events.push(event))
  const approvalId = queue.list()[0].id
  expect(events[0]).toMatchObject({ kind: 'approval-notice' })
  expect(JSON.stringify(events)).toContain('README.md')
  expect(JSON.stringify(events)).toContain('工作区：测试工作区')
  expect(JSON.stringify(events)).not.toMatch(/hello|\/tmp\/demo/)
  expect(queue.answerRemote('different-request', approvalId, false)).toBe(false)
  expect(queue.answerRemote(req.id, approvalId, true)).toBe(true)
  expect(queue.answer(approvalId, true)).toBe(false)
  expect(queue.answerRemote(req.id, approvalId, false)).toBe(false)
  await expect(pending).resolves.toMatchObject({ approved: true })
  expect(events[1]).toMatchObject({ kind: 'approval-closed', status: 'approved' })
})

test('内置命令显示完整命令，机器人和本地审批共享队列', async () => {
  const queue = new WriteApprovalQueue()
  const events: ApprovalEvent[] = []
  const req: RpcRequest = {
    ...request('one'),
    notifyApproval: true,
    operation: 'command.run',
    payload: { command: 'test' },
  }
  const pending = queue.request(req, workspace('one'), (event) => events.push(event))
  const approvalId = queue.list()[0].id
  expect(events[0]).toMatchObject({
    kind: 'approval-notice',
    summary: expect.stringContaining('完整命令：pnpm run test'),
  })
  expect(JSON.stringify(events)).not.toContain('/tmp/demo')
  expect(queue.answerRemote(req.id, approvalId, true)).toBe(true)
  expect(queue.answer(approvalId, false)).toBe(false)
  await expect(pending).resolves.toMatchObject({ approved: true })
})

test('未订阅时不回传审批通知，订阅后发送与本机相同的临时命令详情', async () => {
  const queue = new WriteApprovalQueue()
  const events: ApprovalEvent[] = []
  const requestLocal = queue.request(request('one'), workspace('one'), (event) =>
    events.push(event),
  )
  queue.cancelAll()
  await requestLocal
  expect(events).toHaveLength(0)
  const req: RpcRequest = {
    ...request('one'),
    notifyApproval: true,
    operation: 'command.run',
    payload: { executable: 'node', args: ['-version', '示例参数 带空格'] },
  }
  const pending = queue.request(req, workspace('one'), (event) => events.push(event))
  const { command } = queue.list()[0]
  expect(command?.text).toBe('node -version "示例参数 带空格"')
  expect(events[0]).toMatchObject({
    kind: 'approval-notice',
    summary: expect.stringContaining(
      `完整命令：${command?.text}\n工作目录：工作区根目录\n授权范围：仅本次，不会登记到命令列表。`,
    ),
  })
  expect(JSON.stringify(events)).not.toMatch(/已隐藏|\/tmp\/demo|用途：|执行影响：/)
  expect(queue.answerRemote(req.id, queue.list()[0].id, true)).toBe(true)
  await expect(pending).resolves.toMatchObject({ approved: true })
})

test('版本查询的命令文本在机器人通知和 Runtime 中一致', async () => {
  const queue = new WriteApprovalQueue()
  const send = jest.fn()
  const pending = queue.request(
    {
      ...request('one'),
      notifyApproval: true,
      operation: 'command.run',
      payload: { executable: 'node', args: ['-version'] },
    },
    workspace('one'),
    send,
  )
  expect(queue.list()[0].command?.text).toBe('node -version')
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      summary: expect.stringContaining('完整命令：node -version'),
    }),
  )
  queue.cancelAll()
  await pending
})

/** 两个工作区的远程审批各自结算，错误关联及重复点击不得影响其他任务。 */
test('跨工作区并发审批可逆序结算', async () => {
  const queue = new WriteApprovalQueue()
  const firstEvents: ApprovalEvent[] = []
  const secondEvents: ApprovalEvent[] = []
  const firstReq = { ...request('one'), notifyApproval: true as const }
  const secondReq = { ...request('two'), notifyApproval: true as const }
  const first = queue.request(firstReq, workspace('one'), (event) => firstEvents.push(event))
  const second = queue.request(secondReq, workspace('two'), (event) => secondEvents.push(event))
  const [a, b] = queue.list()
  expect(queue.answerRemote(firstReq.id, b.id, true)).toBe(false)
  expect(queue.answerRemote(secondReq.id, b.id, true)).toBe(true)
  expect(queue.answerRemote(secondReq.id, b.id, false)).toBe(false)
  expect(queue.list().map((item) => item.id)).toEqual([a.id])
  await expect(second).resolves.toMatchObject({ approved: true })
  expect(queue.answerRemote(firstReq.id, a.id, false)).toBe(true)
  await expect(first).resolves.toMatchObject({ approved: false })
  expect(firstEvents[1]).toMatchObject({
    requestId: firstReq.id,
    approvalId: a.id,
    status: 'denied',
  })
  expect(secondEvents[1]).toMatchObject({
    requestId: secondReq.id,
    approvalId: b.id,
    status: 'approved',
  })
})
