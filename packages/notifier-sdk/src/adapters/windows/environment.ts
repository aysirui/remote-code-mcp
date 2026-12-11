import path from 'node:path'

import type { NotificationEnvironment } from '../../core/types'
import { runHelper } from '../branding'

/** node-notifier 12.1.0 捆绑的 x64 SnoreToast 0.9.1 默认应用身份。 */
export const windowsDefaultAppId = 'Snore.DesktopToasts.0.9.1'

/** 使用当前进程所在会话的 WTS 状态与 WinRT 应用通知设置，不读取私有注册表配置。 */
const script = (appId: string | undefined) => `
$ErrorActionPreference = 'Stop'
$result = @{ permission = 'unknown'; desktopSession = 'unknown' }
try {
  $session = [System.Diagnostics.Process]::GetCurrentProcess().SessionId
  if ($session -eq 0 -or -not [Environment]::UserInteractive) {
    $result.desktopSession = 'unavailable'
  } else {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class NotifierSession {
  [DllImport("wtsapi32.dll", SetLastError = true)]
  public static extern bool WTSQuerySessionInformationW(IntPtr server, int session, int infoClass, out IntPtr buffer, out int bytes);
  [DllImport("wtsapi32.dll")]
  public static extern void WTSFreeMemory(IntPtr buffer);
  public static int State(int session) {
    IntPtr buffer;
    int bytes;
    if (!WTSQuerySessionInformationW(IntPtr.Zero, session, 8, out buffer, out bytes)) return -1;
    try { return bytes >= 4 ? Marshal.ReadInt32(buffer) : -1; }
    finally { WTSFreeMemory(buffer); }
  }
}
'@
    $state = [NotifierSession]::State($session)
    if ($state -eq 0) { $result.desktopSession = 'interactive' }
    elseif ($state -in @(4, 6, 7, 8, 9)) { $result.desktopSession = 'unavailable' }
  }
} catch {}
${
  appId
    ? `
try {
  # 首次发送前默认快捷方式可能尚未注册，此时不能推断系统禁止通知。
  $app = Get-StartApps | Where-Object { $_.AppID -eq '${appId}' } | Select-Object -First 1
  if (-not $app) { throw 'Application identity not registered' }
  $manager = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime]
  $setting = $manager::CreateToastNotifier('${appId}').Setting.ToString()
  if ($setting -eq 'Enabled') { $result.permission = 'allowed'; $result.permissionReason = $setting }
  elseif ($setting -in @('DisabledForApplication','DisabledForUser','DisabledByGroupPolicy','DisabledByManifest')) {
    $result.permission = 'denied'; $result.permissionReason = $setting
  }
} catch {}
`
    : ''
}
$result | ConvertTo-Json -Compress
`

/** 使用固定 PowerShell 路径及编码脚本执行平台查询，不经过 shell 命令拼接。 */
export async function runWindowsScript(source: string, run = runHelper) {
  const executable = path.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  )
  return run(executable, [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-EncodedCommand',
    Buffer.from(source, 'utf16le').toString('base64'),
  ])
}

export async function inspectWindowsEnvironment(
  run = runHelper,
  arch = process.arch,
  appId = arch === 'x64' ? windowsDefaultAppId : undefined,
): Promise<NotificationEnvironment> {
  // 未知身份不推断权限；仅允许有效标识进入 WinRT 查询。
  if (appId && !/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,127}$/.test(appId)) appId = undefined
  const unknown: NotificationEnvironment = { permission: 'unknown', desktopSession: 'unknown' }
  try {
    const stdout = await runWindowsScript(script(appId), run)
    const value = JSON.parse(stdout) as Record<string, unknown>
    const desktopSession =
      value.desktopSession === 'interactive' || value.desktopSession === 'unavailable'
        ? value.desktopSession
        : 'unknown'
    const reason = value.permissionReason
    if (appId && value.permission === 'allowed' && reason === 'Enabled')
      return {
        permission: 'allowed',
        permissionReason: reason,
        desktopSession,
        checkedAt: Date.now(),
      }
    if (
      appId &&
      value.permission === 'denied' &&
      (reason === 'DisabledForApplication' ||
        reason === 'DisabledForUser' ||
        reason === 'DisabledByGroupPolicy' ||
        reason === 'DisabledByManifest')
    )
      return {
        permission: 'denied',
        permissionReason: reason,
        desktopSession,
        checkedAt: Date.now(),
      }
    return { ...unknown, desktopSession, checkedAt: Date.now() }
  } catch {
    // PowerShell/WinRT 不可用、超时或结果无法识别，不推断为已拒绝。
    return { ...unknown, checkedAt: Date.now() }
  }
}
