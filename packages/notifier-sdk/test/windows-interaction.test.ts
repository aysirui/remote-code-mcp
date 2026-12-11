import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'

import type { NativeCallback } from '../src/adapters/node-notifier/types'
import { createWindowsInteractions, parseInteraction } from '../src/adapters/windows/interaction'
import { Notifier } from '../src/core'

const appId = 'demo.app'
const buttons = [
  { id: 'review', label: '查看详情' },
  { id: 'approve', label: '批准' },
]

/** 使用真实本地 IPC 连接验证生命周期，仅模拟原生辅助进程；CI 不注册应用或发送桌面通知。 */
function fixture() {
  const events = new EventEmitter()
  const children: (EventEmitter & {
    pid: number
    exitCode: number | null
    signalCode: string | null
    unref: jest.Mock
    kill: jest.Mock
  })[] = []
  const spawn = jest.fn((_helper: string, args: readonly string[]) => {
    const child = Object.assign(new EventEmitter(), {
      pid: 123,
      exitCode: null,
      signalCode: null,
      unref: jest.fn(),
      kill: jest.fn(),
    })
    children.push(child)
    events.emit('spawned', args, child)
    return child as unknown as ChildProcess
  })
  const runHelper = jest.fn(async (_helper: string, _args: string[]) => '')
  const pipeName = () =>
    process.platform === 'win32'
      ? '\\\\.\\pipe\\notifier-test-' + randomUUID()
      : path.join(tmpdir(), 'nt-' + randomUUID().slice(0, 16) + '.sock')
  const interaction = createWindowsInteractions('snoretoast-x64.exe', appId, undefined, {
    spawn: spawn as unknown as typeof import('node:child_process').spawn,
    runHelper,
    pipeName,
  })
  return { events, children, spawn, runHelper, interaction }
}

function frame(id: string, pipe: string, action: string, button?: string) {
  return Buffer.from(
    'action=' +
      action +
      ';notificationId=' +
      id +
      ';pipe=' +
      pipe +
      ';' +
      (button ? 'button=' + button + ';' : '') +
      'version=0.9.1;',
    'utf16le',
  )
}

/** 等待连接完整结束；拆分字节验证 UTF-16LE 不按单个 data chunk 解码。 */
async function writeFrame(pipe: string, data: Buffer) {
  const socket = net.createConnection(pipe)
  await once(socket, 'connect')
  const closed = once(socket, 'close')
  socket.write(data.subarray(0, 7))
  socket.end(data.subarray(7))
  await closed
}

test('严格匹配原生通知 ID、管道和中文按钮，拒绝畸形、重复及未知数据', () => {
  const pipe = '\\\\.\\pipe\\demo'
  const good = frame('42', pipe, 'buttonClicked', '批准')
  expect(parseInteraction(good, 42, pipe, ['批准'])).toEqual({
    action: 'buttonClicked',
    button: '批准',
    activationType: '批准',
  })
  expect(parseInteraction(good, 43, pipe, ['批准'])).toBeUndefined()
  expect(parseInteraction(good, 42, pipe + 'x', ['批准'])).toBeUndefined()
  expect(parseInteraction(good, 42, pipe, ['拒绝'])).toBeUndefined()
  expect(parseInteraction(good.subarray(0, good.length - 1), 42, pipe, ['批准'])).toBeUndefined()
  expect(
    parseInteraction(Buffer.concat([good, Buffer.from('button=拒绝;', 'utf16le')]), 42, pipe, [
      '批准',
    ]),
  ).toBeUndefined()
  expect(parseInteraction(frame('42', pipe, 'clicked'), 42, pipe, ['批准'])).toEqual({
    action: 'clicked',
    activationType: 'clicked',
  })
})

test('真实管道在横幅超时和原始进程退出后仍可接收中文按钮，回传一次并撤回', async () => {
  const f = fixture()
  const client = new Notifier({}, 'win32', '26.0.0', async () => () => ({
    notify: (options, callback) => {
      if (typeof options.remove === 'number') f.interaction.remove(options.remove)
      else f.interaction.send(options, callback)
    },
  }))
  try {
    await client.refresh()
    const started = once(f.events, 'spawned')
    const callback = jest.fn()
    client.notify(
      { id: 'one', title: '测试', body: '测试', buttons, expiresAt: Date.now() + 120000 },
      callback,
    )
    const [args, child] = (await started) as [string[], EventEmitter & { exitCode: number | null }]
    const pipe = args[args.indexOf('-pipeName') + 1]
    const id = args[args.indexOf('-id') + 1]
    expect(args).toContain('查看详情;批准')
    expect(args).toContain(appId)
    await writeFrame(pipe, frame(id, pipe, 'timedout'))
    child.exitCode = 3
    child.emit('exit', 3, null)
    expect(callback).not.toHaveBeenCalled()
    await writeFrame(pipe, frame(id, pipe, 'buttonClicked', '拒绝'))
    expect(callback).not.toHaveBeenCalled()
    await writeFrame(pipe, frame(id, pipe, 'buttonClicked', '查看详情'))
    expect(callback).toHaveBeenCalledTimes(1)
    expect(callback).toHaveBeenCalledWith({ type: 'action', actionId: 'review' })
    expect(f.runHelper).toHaveBeenCalledWith('snoretoast-x64.exe', ['-close', id, '-appID', appId])
    expect(f.interaction.remove(Number(id))).toBe(false)
  } finally {
    client.dispose()
  }
})

test('撤回未完成监听的通知不会启动辅助程序；活动通知撤回后不再接收回调', async () => {
  const f = fixture()
  const callback: NativeCallback = jest.fn()
  const options = { id: 99, title: '测试', message: '测试', actions: ['批准'] }
  f.interaction.send(options, callback)
  expect(f.interaction.remove(99)).toBe(true)
  await new Promise((resolve) => setImmediate(resolve))
  expect(f.spawn).not.toHaveBeenCalled()
  expect(f.runHelper).not.toHaveBeenCalled()
  const started = once(f.events, 'spawned')
  f.interaction.send(options, callback)
  await started
  expect(f.interaction.remove(99)).toBe(true)
  expect(callback).not.toHaveBeenCalled()
  expect(f.runHelper).toHaveBeenCalledWith('snoretoast-x64.exe', ['-close', '99', '-appID', appId])
})

test('多条交互通知的管道及撤回隔离，旧通知到期不影响其他通知', async () => {
  const f = fixture()
  const client = new Notifier({}, 'win32', '26.0.0', async () => () => ({
    notify: (options, callback) => {
      if (typeof options.remove === 'number') f.interaction.remove(options.remove)
      else f.interaction.send(options, callback)
    },
  }))
  try {
    await client.refresh()
    const a = jest.fn()
    const b = jest.fn()
    const startedA = once(f.events, 'spawned')
    const timeout = new Promise<void>((resolve) => {
      client.notify(
        { id: 'a', title: 'A', body: 'A', buttons, expiresAt: Date.now() + 150 },
        (event) => {
          a(event)
          resolve()
        },
      )
    })
    const [argsA] = (await startedA) as [string[]]
    const startedB = once(f.events, 'spawned')
    client.notify({ id: 'b', title: 'B', body: 'B', buttons, expiresAt: Date.now() + 120000 }, b)
    const [argsB] = (await startedB) as [string[]]
    const idA = argsA[argsA.indexOf('-id') + 1]
    const idB = argsB[argsB.indexOf('-id') + 1]
    const pipeB = argsB[argsB.indexOf('-pipeName') + 1]
    await timeout
    expect(a).toHaveBeenCalledWith({ type: 'timeout' })
    expect(f.runHelper).toHaveBeenCalledWith('snoretoast-x64.exe', ['-close', idA, '-appID', appId])
    await writeFrame(pipeB, frame(idA, pipeB, 'buttonClicked', '批准'))
    expect(b).not.toHaveBeenCalled()
    await writeFrame(pipeB, frame(idB, pipeB, 'clicked'))
    expect(b).toHaveBeenCalledWith({ type: 'click' })
    expect(a).toHaveBeenCalledTimes(1)
  } finally {
    client.dispose()
  }
})
