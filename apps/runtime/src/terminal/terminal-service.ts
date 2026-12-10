import { createInterface } from 'node:readline'
import { styleText } from 'node:util'

import type { LocalUiLauncher } from '../local/launch/local-ui-launcher'

import { handleTerminalCommand, printLocalLink, TERMINAL_HELP } from './terminal-commands'
import { registerTerminalOutput } from './terminal-output'

type Input = NodeJS.ReadableStream & { isTTY?: boolean }
type Output = NodeJS.WritableStream & { isTTY?: boolean; hasColors?: () => boolean }

export const TERMINAL_PROMPT = '请输入快捷命令（h 帮助）> '

export function terminalInteractive(input: Input, output: Output, ci = process.env.CI) {
  return Boolean(input.isTTY && output.isTTY && (!ci || ci === 'false' || ci === '0'))
}

interface TerminalOptions {
  launcher: LocalUiLauncher
  status: () => string
  input?: Input
  output?: Output
  ci?: string
  onInterrupt?: () => void
}

/** readline 管理输入缓冲、光标、换行和窗口大小；日志写入前暂时清除提示，写完重新绘制。 */
export function startTerminal({
  launcher,
  status,
  input = process.stdin,
  output = process.stdout,
  ci = process.env.CI,
  onInterrupt = () => {
    process.emit('SIGINT')
  },
}: TerminalOptions) {
  if (!terminalInteractive(input, output, ci)) return undefined
  const enhanced = process.env.TERM !== 'dumb'
  const reader = createInterface({
    input,
    output,
    terminal: enhanced,
    historySize: 0,
    crlfDelay: Infinity,
  })
  const prompt =
    enhanced && output.hasColors?.() && process.env.NO_COLOR === undefined
      ? styleText(['bold', 'cyan'], TERMINAL_PROMPT)
      : TERMINAL_PROMPT
  reader.setPrompt(prompt)
  let closed = false
  let promptVisible = false
  let unregister = () => {}

  function showPrompt() {
    if (closed) return
    reader.prompt(true)
    promptVisible = true
  }

  function around(write: () => void) {
    if (!enhanced || !promptVisible || closed) {
      write()
      return
    }
    const line = reader.line
    const cursor = reader.cursor
    // 通过 readline 自己的重绘逻辑清除旧提示（包括折行），避免直接操作内部行数状态。
    // Node readline 的 line/cursor 运行时属性可同步调整；成对保存与恢复，避免私有 API、模拟按键和历史污染。
    promptVisible = false
    reader.setPrompt('')
    Object.assign(reader, { line: '', cursor: 0 })
    reader.prompt(true)
    try {
      write()
    } finally {
      reader.setPrompt(prompt)
      Object.assign(reader, { line, cursor })
      showPrompt()
    }
  }

  function close() {
    if (closed) return
    if (enhanced && promptVisible) {
      reader.setPrompt('')
      Object.assign(reader, { line: '', cursor: 0 })
      reader.prompt(true)
    }
    promptVisible = false
    reader.close()
  }

  const write = (text: string) => {
    if (!closed) around(() => output.write('\n  ' + text.replaceAll('\n', '\n  ') + '\n\n'))
  }
  const context = {
    launcher,
    status,
    write,
    clear: () => {
      if (!closed) output.write(enhanced ? '\x1b[2J\x1b[H' : '\n')
    },
  }

  reader.on('line', (line) => {
    if (closed) return
    // readline 已将提交行留在日志历史并换行，此时无需再擦除旧提示。
    promptVisible = false
    try {
      handleTerminalCommand(line, context)
    } catch {
      // 终端命令失败不能使 Runtime 退出，也不记录可能含凭据的异常参数。
      write('本地快捷命令执行失败，请重试。')
    } finally {
      showPrompt()
    }
  })
  // terminal:true 使用 raw mode，Ctrl+C 由 readline 转发给 Runtime 的正常退出流程。
  reader.on('SIGINT', () => {
    close()
    onInterrupt()
  })
  reader.on('error', () => {
    close()
    output.write('\n  终端输入不可用，本地服务将继续运行。\n')
  })
  reader.once('close', () => {
    closed = true
    unregister()
    if (promptVisible) output.write('\n')
    promptVisible = false
  })
  if (enhanced) unregister = registerTerminalOutput({ output, around, finish: close })
  printLocalLink(context)
  write(TERMINAL_HELP)
  showPrompt()
  return { close }
}

/** 非交互运行保留原有启动链接，供无 stdin 的服务、CI 和日志采集环境使用。 */
export function printNonInteractiveAccess(
  address: string,
  localKey: string,
  output = process.stdout,
) {
  output.write(
    '\n  Local UI: ' +
      address +
      '/#token=' +
      localKey +
      '\n  This URL is private; do not share its token.\n\n',
  )
}
