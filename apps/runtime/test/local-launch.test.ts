import { once } from 'node:events'
import { PassThrough } from 'node:stream'

import { LocalLaunchTickets } from '../src/local/launch/launch-ticket'
import { LocalUiLauncher } from '../src/local/launch/local-ui-launcher'
import { LocalEvents } from '../src/local/local-events'
import { startLocalServer } from '../src/local/local-server'
import { logger } from '../src/logger'
import { WriteApprovalQueue } from '../src/requests/write-approvals'
import { finishTerminalOutput, writeRuntimeOutput } from '../src/terminal/terminal-output'
import {
  startTerminal,
  TERMINAL_PROMPT,
  terminalInteractive,
} from '../src/terminal/terminal-service'

function ticketFrom(url: string) {
  return new URLSearchParams(new URL(url).hash.slice(1)).get('launch')!
}

test('本地手动链接与自动打开链接使用实际端口、固定页面及独立有效期', () => {
  jest.useFakeTimers()
  try {
    const tickets = new LocalLaunchTickets()
    const open = jest.fn()
    const launcher = new LocalUiLauncher(tickets, open)
    expect(launcher.link()).toBeUndefined()
    expect(launcher.open()).toBe(false)
    launcher.setListeningPort(18788)
    const manual = launcher.link()!
    expect(manual).toMatch(/^http:\/\/127\.0\.0\.1:18788\/#launch=[A-Za-z0-9_-]{43}$/)
    expect(launcher.open('approvals')).toBe(true)
    const automatic = open.mock.calls[0][0] as string
    expect(automatic).toContain('/approvals#launch=')
    expect(automatic).not.toContain('#token=')
    jest.advanceTimersByTime(30001)
    expect(tickets.consume(ticketFrom(automatic))).toBe(false)
    expect(tickets.consume(ticketFrom(manual))).toBe(true)
    expect(tickets.consume(ticketFrom(manual))).toBe(false)
    const expired = launcher.link()!
    jest.advanceTimersByTime(120001)
    expect(tickets.consume(ticketFrom(expired))).toBe(false)
    const outstanding = launcher.link()!
    launcher.dispose()
    expect(tickets.consume(ticketFrom(outstanding))).toBe(false)
    expect(launcher.link()).toBeUndefined()
  } finally {
    jest.useRealTimers()
  }
})

test('浏览器启动失败撤销对应凭据，且不泄露链接给错误回调', () => {
  const tickets = new LocalLaunchTickets()
  const failed = jest.fn()
  const open = jest.fn()
  const launcher = new LocalUiLauncher(tickets, open)
  launcher.setListeningPort(18787)
  expect(launcher.open('home', failed)).toBe(true)
  const [url, onFailure] = open.mock.calls[0] as [string, () => void]
  onFailure()
  expect(failed).toHaveBeenCalledWith()
  expect(tickets.consume(ticketFrom(url))).toBe(false)
  launcher.dispose()
})

test('终端固定命令可反复恢复访问，不执行未知输入且关闭输入不停止 Runtime', () => {
  const input = Object.assign(new PassThrough(), { isTTY: true })
  const output = Object.assign(new PassThrough(), { isTTY: true, columns: 80 })
  let written = ''
  output.on('data', (data) => {
    written += String(data)
  })
  const tickets = new LocalLaunchTickets()
  const open = jest.fn()
  const launcher = new LocalUiLauncher(tickets, open)
  launcher.setListeningPort(18787)
  const terminal = startTerminal({
    launcher,
    input,
    output,
    ci: 'false',
    status: () => '连接状态：已连接',
  })!
  expect(written).toContain('输入命令后按 Enter')
  expect(written).toContain(TERMINAL_PROMPT)
  const first = written.match(/#launch=([A-Za-z0-9_-]{43})/)![1]
  expect(tickets.consume(first)).toBe(true)
  input.write(' l \r\nOPEN\nstatus\nclear\nh\nnode -e ignored\n')
  const links = [...written.matchAll(/#launch=([A-Za-z0-9_-]{43})/g)].map((match) => match[1])
  expect(links).toHaveLength(2)
  expect(links[1]).not.toBe(first)
  expect(tickets.consume(links[1])).toBe(true)
  expect(open).toHaveBeenCalledTimes(1)
  expect(written).toContain('连接状态：已连接')
  expect(written).toContain('\x1b[2J\x1b[H')
  expect(written).toContain('未知快捷命令')
  // readline 回显用户输入，但未知命令只提示帮助，不作为 shell 执行。
  expect(written).not.toContain('#token=')
  const beforeLog = written.length
  writeRuntimeOutput(output, 'latest async log\n')
  expect(written.slice(beforeLog)).toMatch(/latest async log\n[\s\S]*请输入快捷命令/)
  input.write('oen\x1b[D\x1b[D')
  const duringEdit = written.length
  writeRuntimeOutput(output, 'log during input\n')
  expect(written.slice(duringEdit)).toContain(TERMINAL_PROMPT + 'oen')
  input.write('p\r')
  expect(open).toHaveBeenCalledTimes(2)
  terminal.close()
  input.write('open\n')
  expect(open).toHaveBeenCalledTimes(2)
  expect(launcher.address()).toBe('http://127.0.0.1:18787')
  launcher.dispose()
  input.destroy()
  output.destroy()
})

test('非交互或 CI 环境不接管输入、不签发启动凭据', () => {
  const input = new PassThrough()
  const output = Object.assign(new PassThrough(), { isTTY: true })
  const tickets = new LocalLaunchTickets()
  const launcher = new LocalUiLauncher(tickets)
  launcher.setListeningPort(18787)
  const issue = jest.spyOn(tickets, 'issue')
  expect(terminalInteractive(input, output, 'false')).toBe(false)
  expect(startTerminal({ launcher, input, output, ci: 'false', status: () => '' })).toBeUndefined()
  expect(
    startTerminal({
      launcher,
      input: Object.assign(input, { isTTY: true }),
      output,
      ci: 'true',
      status: () => '',
    }),
  ).toBeUndefined()
  expect(input.listenerCount('data')).toBe(0)
  expect(issue).not.toHaveBeenCalled()
  launcher.dispose()
  input.destroy()
  output.destroy()
})

test('本地启动交换接口一次有效，保留 Host/Origin 校验且不能替代管理 Token', async () => {
  const tickets = new LocalLaunchTickets()
  const approvals = new WriteApprovalQueue()
  const server = startLocalServer({
    port: 0,
    localKey: 'test-local-key',
    launchTickets: tickets,
    config: { version: 2, name: '测试', activeServerId: 'server', servers: [], workspaces: [] },
    approvals,
    events: new LocalEvents(),
    status: () => ({ online: true }),
    disconnect: () => {},
    connect: () => {},
    sync: async () => {},
  })
  await once(server, 'listening')
  const port = (server.address() as { port: number }).port
  const base = 'http://127.0.0.1:' + port
  const log = jest.spyOn(logger, 'error').mockImplementation(() => undefined)
  const debug = jest.spyOn(logger, 'debug').mockImplementation(() => undefined)
  const request = (path: string, token?: string, method = 'POST', origin = base) =>
    fetch(base + '/local/api/' + path, {
      method,
      headers: { Origin: origin, ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    })
  try {
    const ticket = tickets.issue()!
    expect((await request('launch')).status).toBe(401)
    expect((await request('status', ticket, 'GET')).status).toBe(401)
    expect((await request('launch', ticket, 'POST', 'https://external.example')).status).toBe(403)
    const result = await request('launch', ticket)
    expect(result.status).toBe(200)
    expect(result.headers.get('cache-control')).toBe('no-store')
    expect(await result.json()).toEqual({ token: 'test-local-key' })
    expect((await request('launch', ticket)).status).toBe(401)
    expect((await request('status', 'test-local-key', 'GET')).status).toBe(200)
    expect((await request('launch', 'test-local-key')).status).toBe(401)
    expect(JSON.stringify([log.mock.calls, debug.mock.calls])).not.toContain(ticket)
    expect(JSON.stringify([log.mock.calls, debug.mock.calls])).not.toContain('test-local-key')
  } finally {
    log.mockRestore()
    debug.mockRestore()
    tickets.dispose()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('折行编辑期间重绘日志，Ctrl+C 恢复终端并只调用一次正常退出回调', () => {
  const raw = jest.fn()
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: raw })
  const output = Object.assign(new PassThrough(), { isTTY: true, columns: 12 })
  let written = ''
  output.on('data', (data) => {
    written += String(data)
  })
  const tickets = new LocalLaunchTickets()
  const launcher = new LocalUiLauncher(tickets)
  launcher.setListeningPort(18787)
  const interrupt = jest.fn()
  const terminal = startTerminal({
    launcher,
    input,
    output,
    ci: 'false',
    status: () => 'ok',
    onInterrupt: interrupt,
  })!
  try {
    expect(raw).toHaveBeenCalledWith(true)
    input.write('status')
    const before = written.length
    writeRuntimeOutput(output, 'wrapped-log\n')
    const update = written.slice(before)
    expect(update).toContain('\x1b[')
    expect(update).toMatch(/\[\d+A[\s\S]*wrapped-log\n/)
    expect(update).toContain(TERMINAL_PROMPT + 'status')
    input.write('\r')
    expect(written).toContain('  ok')
    input.write('\x03')
    expect(interrupt).toHaveBeenCalledTimes(1)
    expect(raw).toHaveBeenLastCalledWith(false)
    const afterClose = written.length
    writeRuntimeOutput(output, 'after-close\n')
    expect(written.slice(afterClose)).toBe('after-close\n')
    finishTerminalOutput()
    expect(interrupt).toHaveBeenCalledTimes(1)
  } finally {
    terminal.close()
    launcher.dispose()
    input.destroy()
    output.destroy()
  }
})

test('普通日志和错误日志共用终端提示，重定向的 stderr 不含控制字符', () => {
  const input = Object.assign(new PassThrough(), { isTTY: true })
  const tickets = new LocalLaunchTickets()
  const launcher = new LocalUiLauncher(tickets)
  launcher.setListeningPort(18787)
  const previousOutTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')
  const previousErrTTY = Object.getOwnPropertyDescriptor(process.stderr, 'isTTY')
  const writes: string[] = []
  Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true })
  Object.defineProperty(process.stderr, 'isTTY', { configurable: true, value: true })
  const stdout = jest.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    writes.push(String(chunk))
    return true
  })
  const stderr = jest.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    writes.push(String(chunk))
    return true
  })
  const terminal = startTerminal({ launcher, input, ci: 'false', status: () => 'ok' })!
  try {
    writes.length = 0
    logger.info('terminal.info')
    expect(writes.join('')).toMatch(/terminal\.info[\s\S]*请输入快捷命令/)
    writes.length = 0
    logger.error('terminal.error')
    expect(writes.join('')).toMatch(/terminal\.error[\s\S]*请输入快捷命令/)
    Object.defineProperty(process.stderr, 'isTTY', { configurable: true, value: false })
    writes.length = 0
    logger.error('terminal.redirected')
    expect(writes.join('')).toContain('terminal.redirected')
    expect(writes.join('')).not.toContain('\x1b')
    expect(writes.join('')).not.toContain('请输入快捷命令')
  } finally {
    terminal.close()
    stdout.mockRestore()
    stderr.mockRestore()
    if (previousOutTTY) Object.defineProperty(process.stdout, 'isTTY', previousOutTTY)
    else Reflect.deleteProperty(process.stdout, 'isTTY')
    if (previousErrTTY) Object.defineProperty(process.stderr, 'isTTY', previousErrTTY)
    else Reflect.deleteProperty(process.stderr, 'isTTY')
    input.destroy()
    launcher.dispose()
  }
})
