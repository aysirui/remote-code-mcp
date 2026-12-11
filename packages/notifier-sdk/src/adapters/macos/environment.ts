import type { NotificationEnvironment } from '../../core/types'
import { runHelper } from '../branding'

/** 控制台用户匹配仅证明该用户拥有前台登录会话，不证明当前进程处于 Aqua 或通知可显示。 */
export async function inspectMacEnvironment(
  run = runHelper,
  uid = process.getuid?.(),
): Promise<NotificationEnvironment> {
  const result: NotificationEnvironment = { permission: 'unsupported', desktopSession: 'unknown' }
  try {
    const owner = (await run('/usr/bin/stat', ['-f', '%u', '/dev/console'])).trim()
    if (uid !== undefined && uid > 0 && owner === String(uid))
      result.desktopSession = 'console-user'
  } catch {
    // 无法查询或其他用户在前台均不能证明当前进程无 GUI 会话。
  }
  return { ...result, checkedAt: Date.now() }
}
