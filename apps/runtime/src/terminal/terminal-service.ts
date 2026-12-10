import { createInterface } from 'node:readline'

import type { LocalUiLauncher } from '../local/launch/local-ui-launcher'

import { handleTerminalCommand, printLocalLink, TERMINAL_HELP } from './terminal-commands'

type Input = NodeJS.ReadableStream & { isTTY?: boolean }
type Output = NodeJS.WritableStream & { isTTY?: boolean }

export function terminalInteractive(input: Input, output: Output, ci = process.env.CI) {
  return Boolean(input.isTTY && output.isTTY && (!ci || ci === 'false' || ci === '0'))
}

interface TerminalOptions {
  launcher: LocalUiLauncher
  status: () => string
  input?: Input
  output?: Output
  ci?: string
}

/** 使用普通行输入，不占用终端滚动区域或切换 raw mode；后台日志继续正常输出。 */
export function startTerminal({
  launcher,
  status,
  input = process.stdin,
  output = process.stdout,
  ci = process.env.CI,
}: TerminalOptions) {
  if (!terminalInteractive(input, output, ci)) return undefined
  let closed = false
  const write = (text: string) => {
    if (!closed) output.write('\n  ' + text.replaceAll('\n', '\n  ') + '\n\n')
  }
  const context = {
    launcher,
    status,
    write,
    clear: () => {
      if (!closed) output.write('\x1b[2J\x1b[H')
    },
  }
  const reader = createInterface({ input, terminal: false, crlfDelay: Infinity })
  reader.on('line', (line) => {
    if (closed) return
    try {
      handleTerminalCommand(line, context)
    } catch {
      // 终端命令失败不能使 Runtime 退出，也不记录可能含凭据的异常参数。
      write('本地快捷命令执行失败，请重试。')
    }
  })
  reader.on('error', () => {
    write('终端输入不可用，本地服务将继续运行。')
    reader.close()
  })
  reader.once('close', () => {
    closed = true
  })
  printLocalLink(context)
  write(TERMINAL_HELP)
  return {
    close() {
      if (!closed) reader.close()
    },
  }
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
