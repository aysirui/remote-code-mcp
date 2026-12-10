type TerminalStream = NodeJS.WritableStream & { isTTY?: boolean }

interface ActiveTerminal {
  output: TerminalStream
  around: (write: () => void) => void
  finish: () => void
}

let active: ActiveTerminal | undefined

/** 只协调 Runtime 自己的日志输出，不全局替换 stdout/stderr 或 console。 */
export function registerTerminalOutput(terminal: ActiveTerminal) {
  active = terminal
  return () => {
    if (active === terminal) active = undefined
  }
}

/** stdout/stderr 都连接当前交互终端时，共用输入区；重定向的流始终直接写入。 */
export function writeRuntimeOutput(stream: TerminalStream, text: string) {
  const terminal = active
  const write = () => {
    stream.write(text)
  }
  if (
    terminal &&
    (stream === terminal.output ||
      (terminal.output === process.stdout && stream === process.stderr && stream.isTTY))
  ) {
    terminal.around(write)
  } else write()
}

/** 致命故障退出前恢复普通终端状态，后续日志无需重绘提示。 */
export function finishTerminalOutput() {
  active?.finish()
}
