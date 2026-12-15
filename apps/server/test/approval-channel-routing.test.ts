import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'

import { WebSocket } from 'ws'

import type { ApprovalNotice } from '@rcm/protocol'

import { env } from '../src/config/env'
import type { ApprovalRecipient } from '../src/modules/notification/channels/bot/types'

import { createBotServices } from './fixtures/device-services'
import { createDeviceServices } from './fixtures/device-services'

test.each([
  ['feishu', 'updated'],
  ['dingtalk', 'updated'],
  ['dingtalk', 'throws'],
  ['wecom', 'accepted'],
  ['wecom', 'unavailable'],
] as const)('结算 %s（%s）使用统一更新，仅在不可更新时补发文字', async (channel, result) => {
  const service = createBotServices({} as never)
  const ref = { botId: channel, cardId: 'test-card', userId: 'test-user' }
  const cards = {
    send: jest.fn().mockResolvedValue(ref),
    update: jest.fn().mockResolvedValue(result),
  }
  service.registry.channels.set(channel, { appId: 'test-app' })
  const sendText = jest.fn().mockResolvedValue(undefined)
  Object.assign(service.registry, { manager: { cards, messages: { send: sendText } } })
  jest.spyOn(service.bindings, 'isCurrent').mockResolvedValue(true)
  const recipient: ApprovalRecipient = {
    channel,
    userId: 'owner',
    appId: 'test-app',
    platformUserId: 'test-user',
    revision: 'test-revision',
    enabled: true,
  }
  const notice: ApprovalNotice = {
    kind: 'approval-notice',
    approvalId: randomUUID(),
    requestId: randomUUID(),
    expiresAt: Date.now() + 60_000,
    summary: '工作区：项目\n完整命令：node --version',
  }
  const answer = jest.fn(async () => true)
  await service.cards.deliver(recipient, notice, '测试电脑', answer)
  expect(cards.send).toHaveBeenCalledWith(
    { botId: channel, userId: recipient.platformUserId },
    expect.any(Object),
  )
  expect(cards.send.mock.calls[0][1].buttons.map(({ id }: { id: string }) => id)).toEqual([
    'deny',
    'approve',
  ])
  if (result === 'throws') cards.update.mockRejectedValue(new Error('平台故障'))
  const original = cards.send.mock.calls[0][1].body
  const update = jest.fn().mockResolvedValue('accepted')
  await service.cards.handleAction({
    botId: channel,
    cardId: ref.cardId,
    actorId: 'other-user',
    actionId: 'approve',
    update,
  })
  expect(answer).not.toHaveBeenCalled()
  // SDK 允许群卡回调，但 RCM 审批业务只接受私发场景，即使点击者身份相同也拒绝群事件。
  await service.cards.handleAction({
    botId: channel,
    cardId: ref.cardId,
    actorId: recipient.platformUserId,
    actionId: 'approve',
    update,
    conversation: { botId: channel, type: 'group', chatId: 'group-room' },
  })
  expect(answer).not.toHaveBeenCalled()
  await service.cards.handleAction({
    botId: channel,
    cardId: ref.cardId,
    actorId: recipient.platformUserId,
    actionId: 'approve',
    update,
  })
  expect(answer).toHaveBeenCalledWith(true)
  await service.cards.close(ref, 'approved')
  expect(cards.update).toHaveBeenCalledWith(ref, {
    title: '审批已通过',
    body: original,
    buttons: [],
  })
  if (result === 'unavailable' || result === 'throws') {
    expect(sendText).toHaveBeenCalledWith(
      { botId: channel, userId: recipient.platformUserId },
      `审批已通过\n审批编号 ${notice.approvalId.slice(0, 8)}`,
    )
  } else {
    expect(sendText).not.toHaveBeenCalled()
  }
  expect(cards.send).toHaveBeenCalledTimes(1)
})

test('旧卡片、并发点击和未确认结果向有效绑定反馈，不重复转发审批', async () => {
  const service = createBotServices({} as never)
  const channel = 'dingtalk' as const
  const ref = { botId: channel, cardId: 'test-card', userId: 'test-user' }
  const cards = {
    send: jest.fn().mockResolvedValue(ref),
    update: jest.fn().mockResolvedValue('updated'),
  }
  const sendText = jest.fn().mockResolvedValue(undefined)
  Object.assign(service.registry, { manager: { cards, messages: { send: sendText } } })
  const current = jest.spyOn(service.bindings, 'isCurrent').mockResolvedValue(true)
  const recipient: ApprovalRecipient = {
    channel,
    userId: 'owner',
    appId: 'test-app',
    platformUserId: 'test-user',
    revision: 'test-revision',
    enabled: true,
  }
  const notice: ApprovalNotice = {
    kind: 'approval-notice',
    approvalId: randomUUID(),
    requestId: randomUUID(),
    expiresAt: Date.now() + 60_000,
    summary: '工作区：项目',
  }
  let decide!: (value: boolean) => void
  const answer = jest.fn(
    () =>
      new Promise<boolean>((resolve) => {
        decide = resolve
      }),
  )
  await service.cards.deliver(recipient, notice, '测试电脑', answer)
  const event = {
    botId: channel,
    cardId: ref.cardId,
    actorId: recipient.platformUserId,
    actionId: 'approve',
    update: jest.fn(),
  }
  const pending = service.cards.handleAction(event)
  await service.cards.handleAction(event)
  expect(answer).toHaveBeenCalledTimes(1)
  expect(sendText).toHaveBeenLastCalledWith(
    expect.any(Object),
    expect.stringContaining('审批正在处理'),
  )
  decide(false)
  await pending
  expect(sendText).toHaveBeenLastCalledWith(
    expect.any(Object),
    expect.stringContaining('审批尚未确认'),
  )
  await service.cards.close(ref, 'approved')
  await service.cards.handleAction(event)
  expect(sendText).toHaveBeenLastCalledWith(
    expect.any(Object),
    expect.stringContaining('审批已通过'),
  )
  expect(answer).toHaveBeenCalledTimes(1)
  expect(cards.update).toHaveBeenCalledTimes(1)
  sendText.mockClear()
  await service.cards.handleAction({ ...event, actorId: 'other-user' })
  current.mockResolvedValue(false)
  await service.cards.handleAction(event)
  expect(sendText).not.toHaveBeenCalled()
})

/** 模拟设备侧事件，不连接真实飞书或数据库。 */
test('多渠道独立投递，绑定变更后旧卡片失效，审批结果同步到所有成功投递的卡片', async () => {
  const binding = {
    userId: 'owner',
    appId: 'cli_test',
    platformUserId: 'ou_test',
    revision: 'original',
    enabled: true,
  }
  const recipients = jest
    .fn()
    .mockResolvedValue(['feishu', 'wecom', 'dingtalk'].map((channel) => ({ ...binding, channel })))
  const isCurrent = jest.fn().mockResolvedValue(true)
  const answers = new Map<string, (approved: boolean) => Promise<boolean>>()
  const deliver = jest.fn(
    async (
      recipient: ApprovalRecipient,
      _notice: unknown,
      _deviceName: string,
      decide: (approved: boolean) => Promise<boolean>,
    ) => {
      if (recipient.channel === 'dingtalk') throw new Error('平台故障')
      answers.set(recipient.channel, decide)
      return {
        botId: recipient.channel,
        userId: recipient.platformUserId,
        cardId: recipient.channel,
      }
    },
  )
  const close = jest.fn().mockResolvedValue(undefined)
  const query = { from: () => query, where: () => query, limit: () => query }
  const hub = createDeviceServices(
    {
      db: { select: () => query },
      nextRow: jest.fn().mockResolvedValue({
        id: 'device',
        deviceId: 'device',
        localFileReadPolicy: 'approval',
        localCommandPolicy: 'allow',
        status: 'active',
        name: '办公室电脑',
      }),
      recordOperation: jest.fn().mockResolvedValue(undefined),
    } as never,
    undefined,
    { recipients, isCurrent, deliver, close },
  )
  const socket = new EventEmitter() as WebSocket
  Object.defineProperty(socket, 'readyState', { value: WebSocket.OPEN })
  const send = jest.fn(
    (_message: unknown, optionsOrCallback?: unknown, callback?: (error?: Error) => void) => {
      if (typeof optionsOrCallback === 'function') optionsOrCallback()
      else callback?.()
    },
  )
  socket.send = send
  const other = new EventEmitter() as WebSocket
  hub.websocket['accept'](socket, 'device')
  hub.websocket['accept'](other, 'other-device')
  try {
    const completion = hub.rpc.execute('owner', 'client', randomUUID(), 'file.read', {
      path: 'demo.txt',
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
    const request = JSON.parse(String(send.mock.calls[0][0]))
    expect(request.notifyApproval).toBe(true)
    const approvalId = randomUUID()
    const notice = {
      kind: 'approval-notice',
      requestId: request.id,
      approvalId,
      summary: '路径：demo.txt',
      expiresAt: Date.now() + 60_000,
    }
    other.emit('message', JSON.stringify(notice))
    expect(deliver).not.toHaveBeenCalled()
    socket.emit('message', JSON.stringify(notice))
    socket.emit('message', JSON.stringify(notice))
    expect(deliver).toHaveBeenCalledTimes(3)
    expect(deliver).toHaveBeenCalledWith(
      expect.objectContaining({ channel: 'feishu' }),
      notice,
      '办公室电脑',
      expect.any(Function),
    )
    const decision = answers.get('feishu')!(true)
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(JSON.parse(String(send.mock.calls[1][0]))).toEqual({
      kind: 'approval-answer',
      requestId: request.id,
      approvalId,
      approved: true,
    })
    isCurrent.mockResolvedValue(false)
    await answers.get('wecom')!(false)
    expect(send).toHaveBeenCalledTimes(2)
    socket.emit(
      'message',
      JSON.stringify({
        kind: 'approval-closed',
        requestId: request.id,
        approvalId,
        status: 'approved',
      }),
    )
    socket.emit(
      'message',
      JSON.stringify({ kind: 'response', id: request.id, success: true, data: 'ok' }),
    )
    await expect(decision).resolves.toBe(true)
    await expect(completion).resolves.toBe('ok')
    expect(close).toHaveBeenCalledWith(
      { botId: 'feishu', userId: binding.platformUserId, cardId: 'feishu' },
      'approved',
    )
    expect(close).toHaveBeenCalledWith(
      { botId: 'wecom', userId: binding.platformUserId, cardId: 'wecom' },
      'approved',
    )
    expect(close).toHaveBeenCalledTimes(2)
  } finally {
    socket.emit('close')
    other.emit('close')
  }
})

test('未配置机器人时不访问绑定表、不返回渠道也不启动适配器', async () => {
  jest.spyOn(env, 'feishuApproval', 'get').mockReturnValue(undefined)
  jest.spyOn(env, 'wecomApproval', 'get').mockReturnValue(undefined)
  jest.spyOn(env, 'dingtalkApproval', 'get').mockReturnValue(undefined)
  const store = { db: { select: jest.fn() } }
  const service = createBotServices(store as never)
  try {
    service.lifecycle.onApplicationBootstrap()
    await expect(service.bindings.status('owner')).resolves.toEqual([])
    await expect(service.bindings.recipients('owner')).resolves.toEqual([])
    expect(store.db.select).not.toHaveBeenCalled()
  } finally {
    await service.lifecycle.onApplicationShutdown()
    jest.restoreAllMocks()
  }
})

test.each(['feishu', 'wecom', 'dingtalk'] as const)(
  '%s 自动执行结果无审批按钮、展示完整命令；原审批卡可更新',
  async (channel) => {
    const service = createBotServices({} as never)
    const ref = { botId: channel, cardId: 'test-card', userId: 'test-user' }
    const cards = {
      send: jest.fn().mockResolvedValue(ref),
      update: jest.fn().mockResolvedValue('updated'),
    }
    const sendText = jest.fn().mockResolvedValue(undefined)
    Object.assign(service.registry, { manager: { cards, messages: { send: sendText } } })
    const current = jest.spyOn(service.bindings, 'isCurrent').mockResolvedValue(true)
    const recipient: ApprovalRecipient = {
      channel,
      userId: 'owner',
      appId: 'app',
      platformUserId: 'test-user',
      revision: 'revision',
      enabled: true,
    }
    const notice = {
      requestId: randomUUID(),
      deviceName: '电脑',
      workspaceName: '项目',
      commandText: 'node --version --token example-value',
      status: 'success' as const,
      exitCode: 0,
      durationMs: 10,
      mode: 'automatic' as const,
    }
    await service.results.notifyCommandResult(recipient, notice)
    expect(cards.send).toHaveBeenCalledWith(
      { botId: channel, userId: 'test-user' },
      expect.objectContaining({
        title: 'RCM 命令执行成功',
        buttons: [],
        body: expect.stringContaining('完全允许 · 自动执行'),
      }),
    )
    expect(JSON.stringify(cards.send.mock.calls)).toContain(
      '完整命令：node --version --token example-value',
    )
    await service.results.notifyCommandResult(recipient, { ...notice, mode: 'approved' }, ref)
    expect(cards.update).toHaveBeenCalledWith(
      ref,
      expect.objectContaining({ buttons: [], body: expect.stringContaining('人工审批') }),
    )
    expect(cards.send).toHaveBeenCalledTimes(1)
    cards.update.mockResolvedValue('unavailable')
    await service.results.notifyCommandResult(recipient, { ...notice, mode: 'approved' }, ref)
    expect(sendText).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('退出码：0'))
    cards.send.mockRejectedValue(Error('card unavailable'))
    await service.results.notifyCommandResult(recipient, {
      ...notice,
      status: 'blocked',
      errorCode: 'COMMAND_SAFETY_DENIED',
      mode: undefined,
    })
    expect(sendText).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('RCM 安全拦截'),
    )
    current.mockResolvedValue(false)
    await service.results.notifyCommandResult(recipient, notice)
    expect(cards.send).toHaveBeenCalledTimes(2)
  },
)

test('普通命令和 Git 操作静默，审批及安全拦截结算不影响 RPC', async () => {
  const recipient: ApprovalRecipient = {
    channel: 'dingtalk',
    userId: 'owner',
    appId: 'app',
    platformUserId: 'test-user',
    revision: 'revision',
    enabled: true,
  }
  const notifyCommandResult = jest.fn().mockImplementation(() => new Promise(() => {}))
  const notifyGitResult = jest.fn().mockRejectedValue(Error('bot unavailable'))
  const channels = {
    recipients: jest.fn().mockResolvedValue([recipient]),
    notifyCommandResult,
    notifyGitResult,
    close: jest.fn(),
  }
  const query = { from: () => query, where: () => query, limit: () => query }
  const hub = createDeviceServices(
    {
      db: { select: () => query },
      nextRow: jest.fn().mockResolvedValue({
        id: 'device',
        deviceId: 'device',
        localFileReadPolicy: 'allow',
        localFileWritePolicy: 'allow',
        localGitWritePolicy: 'allow',
        localGitReadPolicy: 'allow',
        localCommandPolicy: 'allow',
        status: 'active',
        name: '项目',
      }),
      recordOperation: jest.fn().mockResolvedValue(undefined),
    } as never,
    undefined,
    channels,
  )
  const socket = new EventEmitter() as WebSocket
  Object.defineProperty(socket, 'readyState', { value: WebSocket.OPEN })
  const send = jest.fn(
    (_message: unknown, optionsOrCallback?: unknown, callback?: (error?: Error) => void) => {
      if (typeof optionsOrCallback === 'function') optionsOrCallback()
      else callback?.()
    },
  )
  socket.send = send
  hub.websocket['accept'](socket, 'device')
  try {
    const completion = hub.rpc.execute('owner', 'client', randomUUID(), 'command.run', {
      executable: 'node',
      args: ['--version'],
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
    const request = JSON.parse(String(send.mock.calls[0][0]))
    const response = {
      kind: 'response',
      id: request.id,
      success: true,
      data: { command: 'node', exitCode: 0, output: 'private-output', truncated: false },
      commandAudit: { executable: 'node', args: ['--version'] },
      commandExecution: { mode: 'automatic', durationMs: 25, commandText: 'node --version' },
    }
    socket.emit('message', JSON.stringify(response))
    socket.emit('message', JSON.stringify(response))
    await expect(completion).resolves.toMatchObject({ exitCode: 0, requestId: request.id })
    expect(notifyCommandResult).not.toHaveBeenCalled()

    // 普通命令无论成功、失败或超时均不推送；已审批操作仍结算。
    for (const [mode, errorCode, notify] of [
      ['builtin', 'COMMAND_EXIT_NONZERO', false],
      ['automatic', 'COMMAND_EXIT_NONZERO', false],
      ['custom', 'COMMAND_EXIT_NONZERO', false],
      ['automatic', 'COMMAND_TIMEOUT', false],
      ['builtin', 'COMMAND_START_FAILED', false],
      ['approved', 'COMMAND_EXIT_NONZERO', true],
      ['approved', undefined, true],
    ] as const) {
      const success = errorCode === undefined
      const before = notifyCommandResult.mock.calls.length
      const index = send.mock.calls.length
      const completion = hub.rpc.execute('owner', 'client', randomUUID(), 'command.run', {
        command: 'test',
      })
      const settled = success
        ? expect(completion).resolves.toMatchObject({ exitCode: 0 })
        : expect(completion).rejects.toMatchObject({ message: errorCode })
      await new Promise<void>((resolve) => setImmediate(resolve))
      const req = JSON.parse(String(send.mock.calls[index][0]))
      socket.emit(
        'message',
        JSON.stringify({
          ...response,
          id: req.id,
          success,
          commandAudit: { executable: 'pnpm', args: ['[已隐藏]'] },
          commandExecution: {
            mode,
            durationMs: 20,
            commandText: 'pnpm run test --example-value',
          },
          data: { ...response.data, exitCode: success ? 0 : 1 },
          ...(success ? {} : { error: { code: errorCode, message: errorCode } }),
        }),
      )
      await settled
      expect(notifyCommandResult).toHaveBeenCalledTimes(before + (notify ? 1 : 0))
      if (notify)
        expect(notifyCommandResult).toHaveBeenLastCalledWith(
          recipient,
          expect.objectContaining({
            mode,
            status: success ? 'success' : 'failed',
            commandText: 'pnpm run test --example-value',
          }),
          undefined,
        )
    }
    expect(JSON.stringify((hub.audit.record as jest.Mock).mock.calls)).not.toContain(
      'example-value',
    )
    const beforeBlocked = notifyCommandResult.mock.calls.length
    const blockedIndex = send.mock.calls.length
    notifyCommandResult.mockRejectedValueOnce(Error('bot unavailable'))
    const blocked = hub.rpc.execute('owner', 'client', randomUUID(), 'command.run', {
      executable: 'rm',
      args: ['--version'],
    })
    const rejected = expect(blocked).rejects.toThrow('COMMAND_SAFETY_DENIED')
    await new Promise<void>((resolve) => setImmediate(resolve))
    const next = JSON.parse(String(send.mock.calls[blockedIndex][0]))
    socket.emit(
      'message',
      JSON.stringify({
        kind: 'response',
        id: next.id,
        success: false,
        error: { code: 'COMMAND_SAFETY_DENIED', message: 'COMMAND_SAFETY_DENIED' },
      }),
    )
    await rejected
    expect(notifyCommandResult).toHaveBeenCalledTimes(beforeBlocked + 1)
    expect(notifyCommandResult).toHaveBeenLastCalledWith(
      recipient,
      expect.objectContaining({ status: 'blocked', errorCode: 'COMMAND_SAFETY_DENIED' }),
      undefined,
    )
    const gitBlockedIndex = send.mock.calls.length
    const gitBlocked = hub.rpc.execute('owner', 'client', randomUUID(), 'git.status', {})
    const gitRejected = expect(gitBlocked).rejects.toThrow('GIT_UNSAFE_CONFIGURATION')
    await new Promise<void>((resolve) => setImmediate(resolve))
    socket.emit(
      'message',
      JSON.stringify({
        kind: 'response',
        id: JSON.parse(String(send.mock.calls[gitBlockedIndex][0])).id,
        success: false,
        gitExecution: {
          durationMs: 0,
          safetyReason: '禁止外部配置',
          blockedOptions: ['include.path'],
        },
        error: { code: 'GIT_UNSAFE_CONFIGURATION', message: 'GIT_UNSAFE_CONFIGURATION' },
      }),
    )
    await gitRejected
    expect(notifyGitResult).toHaveBeenCalledWith(
      recipient,
      expect.objectContaining({
        status: 'blocked',
        safetyReason: '禁止外部配置',
        blockedOptions: ['include.path'],
      }),
      undefined,
    )
    notifyGitResult.mockClear()
    const payload = { message: '仅通知使用的提交说明' }
    const commitIndex = send.mock.calls.length
    const commit = hub.rpc.execute('owner', 'client', randomUUID(), 'git.commit', payload)
    await new Promise<void>((resolve) => setImmediate(resolve))
    const requestForCommit = JSON.parse(String(send.mock.calls[commitIndex][0]))
    const receipt = { branch: 'main', hash: 'a'.repeat(40) }
    const gitResponse = {
      kind: 'response',
      id: requestForCommit.id,
      success: true,
      data: { committed: ['sample.txt'], tree: 'a'.repeat(40), output: 'private-git-output' },
      gitExecution: { receipt, durationMs: 25 },
    }
    socket.emit('message', JSON.stringify(gitResponse))
    socket.emit('message', JSON.stringify(gitResponse))
    await expect(commit).resolves.toMatchObject({ committed: ['sample.txt'] })
    expect(notifyGitResult).not.toHaveBeenCalled()
    expect(JSON.stringify((hub.audit.record as jest.Mock).mock.calls)).not.toContain(
      payload.message,
    )
  } finally {
    socket.emit('close')
  }
})
