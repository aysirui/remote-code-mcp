import { spawn } from 'node:child_process'
import path from 'node:path'

import { LocalLaunchTickets } from './launch-ticket'

type LocalPage = 'home' | 'approvals'
type BrowserOpener = (url: string, failed: () => void) => void

/** 仅启动本机默认浏览器；不经过 shell，不传长期管理 Token。 */
function openBrowser(url: string, failed: () => void) {
  let executable: string
  let args = [url]
  switch (process.platform) {
    case 'win32':
      executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'rundll32.exe')
      args = ['url.dll,FileProtocolHandler', url]
      break
    case 'darwin':
      executable = '/usr/bin/open'
      break
    case 'linux':
      executable = 'xdg-open'
      break
    default:
      throw Error('LOCAL_BROWSER_UNSUPPORTED')
  }
  const child = spawn(executable, args, { detached: true, stdio: 'ignore', windowsHide: true })
  let reported = false
  function fail() {
    if (reported) return
    reported = true
    failed()
  }
  child.once('error', fail)
  child.once('exit', (code, signal) => {
    if (code !== 0 || signal) fail()
  })
  child.unref()
}

/** 终端、系统通知等本机交互入口共用固定页面与一次性凭据，不接受任意 URL。 */
export class LocalUiLauncher {
  private port?: number
  private stopped = false

  constructor(
    private readonly tickets: LocalLaunchTickets,
    private readonly openBrowserImpl: BrowserOpener = openBrowser,
  ) {}

  setListeningPort(port: number) {
    if (!this.stopped && Number.isInteger(port) && port > 0 && port <= 65535) this.port = port
  }

  address() {
    return this.port && !this.stopped ? 'http://127.0.0.1:' + this.port : undefined
  }

  private createLink(page: LocalPage, kind: 'automatic' | 'manual') {
    const address = this.address()
    if (!address) return undefined
    const ticket = this.tickets.issue(kind)
    if (!ticket) return undefined
    const route = page === 'approvals' ? '/approvals' : '/'
    return { url: address + route + '#launch=' + ticket, ticket }
  }

  /** 手动复制链接预留更长的有效期。 */
  link(page: LocalPage = 'home') {
    return this.createLink(page, 'manual')?.url
  }

  /** 返回是否已请求打开浏览器，而非浏览器是否真的完成了登录。 */
  open(page: LocalPage = 'home', onFailure: () => void = () => {}) {
    const link = this.createLink(page, 'automatic')
    if (!link) return false
    try {
      this.openBrowserImpl(link.url, () => {
        this.tickets.revoke(link.ticket)
        if (!this.stopped) onFailure()
      })
      return true
    } catch {
      this.tickets.revoke(link.ticket)
      return false
    }
  }

  dispose() {
    this.stopped = true
    this.port = undefined
    this.tickets.dispose()
  }
}
