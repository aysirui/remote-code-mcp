import path from 'node:path'

import type { NotificationEnvironment } from '@rcm/protocol'

import { notificationAppId, runHelper } from './branding'

/** 使用当前进程所在会话的 WTS 状态与 WinRT 应用通知设置，不读取私有注册表配置。 */
const script = (registered: boolean) => `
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
public static class RcmSession {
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
    $state = [RcmSession]::State($session)
    if ($state -eq 0) { $result.desktopSession = 'interactive' }
    elseif ($state -in @(4, 6, 7, 8, 9)) { $result.desktopSession = 'unavailable' }
  }
} catch {}
${
  registered
    ? `
try {
  $manager = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime]
  $setting = $manager::CreateToastNotifier('${notificationAppId}').Setting.ToString()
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

export async function inspectWindowsEnvironment(
  registered: boolean,
  run = runHelper,
): Promise<NotificationEnvironment> {
  const unknown: NotificationEnvironment = { permission: 'unknown', desktopSession: 'unknown' }
  try {
    const executable = path.join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    )
    const stdout = await run(executable, [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(script(registered), 'utf16le').toString('base64'),
    ])
    const value = JSON.parse(stdout) as Record<string, unknown>
    const desktopSession =
      value.desktopSession === 'interactive' || value.desktopSession === 'unavailable'
        ? value.desktopSession
        : 'unknown'
    const reason = value.permissionReason
    if (registered && value.permission === 'allowed' && reason === 'Enabled')
      return {
        permission: 'allowed',
        permissionReason: reason,
        desktopSession,
        checkedAt: Date.now(),
      }
    if (
      registered &&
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
