import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import net from 'node:net'
import { fileURLToPath } from 'node:url'

import type { NotifierOptions } from '../../core/types'
import { runHelper } from '../branding'
import type { NativeCallback } from '../node-notifier/types'

/** 每条交互通知独立监听，生命周期由 SDK 的 remove/到期控制，而非发送进程退出。 */
type Interaction = { close: () => void; withdraw: () => void }

/** 只解析属于当前通知的完整原生事件，拒绝重复字段、未知按钮及其他管道的数据。 */
export function parseInteraction(data: Buffer, id: number, pipe: string, buttons: string[]) {
  if (!data.length || data.length % 2 || data.length > 16384) return undefined
  let raw = data.toString('utf16le')
  while (raw.endsWith('\u0000')) raw = raw.slice(0, -1)
  if (!raw.endsWith(';')) return undefined
  const fields = new Map<string, string>()
  for (const field of raw.slice(0, -1).split(';')) {
    const separator = field.indexOf('=')
    if (separator <= 0 || fields.has(field.slice(0, separator))) return undefined
    fields.set(field.slice(0, separator), field.slice(separator + 1))
  }
  if (fields.get('notificationId') !== String(id) || fields.get('pipe') !== pipe) return undefined
  const action = fields.get('action')
  const button = fields.get('button')
  if (action === 'buttonClicked' && button && buttons.includes(button))
    return { action, button, activationType: button }
  if (
    action === 'clicked' ||
    action === 'hidden' ||
    action === 'dismissed' ||
    action === 'timedout'
  )
    return { action, activationType: action }
  return undefined
}

/**
 * 使用 node-notifier 随附的 SnoreToast x64 原生程序。
 * Windows 横幅 timedout/发送进程退出 3 不是业务通知到期，COM 可在之后重新激活并写入原管道。
 * 仅当前通知的合法事件可以触发回调，SDK 继续负责有效期、撤回和业务动作映射。
 */
export function createWindowsInteractions(
  helper: string,
  appId: string,
  logger?: NotifierOptions['logger'],
  dependencies = { spawn, runHelper, pipeName: () => '\\\\.\\pipe\\notifier-' + randomUUID() },
) {
  const sessions = new Map<number, Interaction>()

  /** 撤回时先断开监听，再关闭原生通知；取消尚未发送的通知不启动辅助程序。 */
  function remove(id: number) {
    const session = sessions.get(id)
    if (!session) return false
    sessions.delete(id)
    session.close()
    session.withdraw()
    return true
  }

  /** 监听成功后才发送通知；每次连接独立组帧，不把横幅超时与后续点击拼接。 */
  function send(options: Record<string, unknown>, callback: NativeCallback) {
    const id = options.id as number
    const buttons = options.actions as string[]
    const pipe = dependencies.pipeName()
    let closed = false
    let child: ReturnType<typeof spawn> | undefined
    const sockets = new Set<net.Socket>()
    const server = net.createServer((socket) => {
      if (closed) {
        socket.destroy()
        return
      }
      sockets.add(socket)
      socket.unref()
      socket.setTimeout(5000, () => socket.destroy())
      const chunks: Buffer[] = []
      let size = 0
      socket.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > 16384) {
          socket.destroy()
          return
        }
        chunks.push(chunk)
      })
      socket.on('error', () => socket.destroy())
      socket.on('close', () => sockets.delete(socket))
      socket.on('end', () => {
        if (closed) return
        const event = parseInteraction(Buffer.concat(chunks), id, pipe, buttons)
        if (!event) {
          logger?.('debug', 'notification.windows_event_ignored', {
            nativeId: id,
            code: 'INVALID_PIPE_EVENT',
          })
          return
        }
        if (event.action === 'timedout') {
          // 横幅已隐藏但通知中心仍可交互，绝不向 SDK 回传终止事件。
          logger?.('debug', 'notification.windows_banner_timeout', { nativeId: id })
          return
        }
        finish(null, event.activationType, event)
      })
    })
    server.maxConnections = 4

    const close = () => {
      if (closed) return
      closed = true
      server.close()
      for (const socket of sockets) socket.destroy()
    }
    const finish: NativeCallback = (error, response, metadata) => {
      if (closed) return
      close()
      callback(error, response, metadata)
    }
    sessions.set(id, {
      close,
      withdraw: () => {
        if (!child?.pid) return
        const original = child
        // -close 复用 SnoreToast 自身通知撤回逻辑，不清理其他应用或其他通知。
        void dependencies.runHelper(helper, ['-close', String(id), '-appID', appId]).catch(() => {
          logger?.('debug', 'notification.windows_withdraw_failed', { nativeId: id })
          if (original.exitCode === null && original.signalCode === null) original.kill()
        })
      },
    })
    server.on('error', (error) => finish(error, undefined))
    server.listen(pipe, () => {
      if (closed) return
      server.unref()
      try {
        const icon =
          typeof options.icon === 'string' && options.icon.startsWith('file:')
            ? fileURLToPath(options.icon)
            : options.icon
        const args = [
          '-t',
          String(options.title || 'Node Notification:'),
          '-m',
          String(options.message ?? '')
            .split('\x1b')
            .join(''),
          '-b',
          buttons.join(';'),
          '-id',
          String(id),
          '-d',
          'long',
          ...(options.sound ? ['-s', 'ms-winsoundevent:Notification.Default'] : ['-silent']),
          ...(typeof icon === 'string' && icon ? ['-p', icon] : []),
          '-pipeName',
          pipe,
          '-appID',
          appId,
        ]
        child = dependencies.spawn(helper, args, { windowsHide: true, stdio: 'ignore' })
        child.unref()
        child.once('error', (error) => finish(error, undefined))
        child.once('exit', (code, signal) => {
          if (closed) return
          logger?.('debug', 'notification.windows_helper_exit', { nativeId: id, code, signal })
          // 0/4 的实际动作只认管道，3 之后继续等待 COM；关闭/隐藏无需等待业务到期。
          if (code === 1 || code === 2) finish(null, 'dismissed', { action: 'dismissed' })
          else if (code !== 0 && code !== 3 && code !== 4)
            finish(Error('WINDOWS_NOTIFICATION_NATIVE_FAILED'), undefined)
        })
      } catch (error) {
        finish(error, undefined)
      }
    })
  }

  return { send, remove }
}
