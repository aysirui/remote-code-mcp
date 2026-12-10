import type { LocalUiLauncher } from '../local/launch/local-ui-launcher'

export const TERMINAL_HELP = [
  'RCM 本地快捷命令（输入命令后按 Enter）：',
  '  o / open    打开本地管理页面',
  '  l / link    生成一次性访问链接（2 分钟有效）',
  '  s / status  查看运行状态',
  '  c / clear   清理当前终端屏幕',
  '  h / help    查看帮助',
  '  Ctrl+C      停止 Runtime',
].join('\n')

interface TerminalCommandContext {
  launcher: LocalUiLauncher
  status: () => string
  write: (text: string) => void
  clear: () => void
}

export function printLocalLink(context: Pick<TerminalCommandContext, 'launcher' | 'write'>) {
  const url = context.launcher.link()
  if (!url) {
    context.write('暂时无法生成访问链接，请稍后重试。')
    return
  }
  context.write('Local UI: ' + url + '\n此链接 2 分钟内仅可使用一次，请勿分享。')
}

/** 只接受完整的固定命令，不转发给 RPC 或命令执行器，也不回显未知输入。 */
export function handleTerminalCommand(line: string, context: TerminalCommandContext) {
  const command = line.trim().toLowerCase()
  switch (command) {
    case 'o':
    case 'open': {
      const failure = () => context.write('无法打开默认浏览器，请输入 l 获取链接并手动打开。')
      if (context.launcher.open('home', failure)) context.write('已请求打开本地管理页面。')
      else failure()
      break
    }
    case 'l':
    case 'link':
      printLocalLink(context)
      break
    case 's':
    case 'status':
      context.write(context.status())
      break
    case 'c':
    case 'clear':
      context.clear()
      context.write('RCM Runtime · 输入 h 查看快捷命令。')
      break
    case 'h':
    case 'help':
      context.write(TERMINAL_HELP)
      break
    case '':
      break
    default:
      context.write('未知快捷命令，请输入 h 查看帮助。')
  }
}
