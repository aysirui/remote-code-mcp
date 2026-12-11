import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import type { NotifierOptions } from '../../core/types'
import { brandRevision, exists, roundedPngIcon, runHelper } from '../branding'

import { runWindowsScript } from './environment'

type Brand = NonNullable<NotifierOptions['brand']>

/** 与 node-notifier 12.1.0 捆绑的 x64 SnoreToast v0.9.1 对应；升级依赖时同步核对。 */
export const toastActivatorClsid = '{849c2549-fe1e-4aa6-bb93-4690993ccb89}'

interface IdentityRegistration {
  shortcut: string
  shortcutExists: boolean
  appId?: string
  activator?: string
  target?: string
  server?: string
  customActivator?: string
  displayName?: string
  iconUri?: string
}

export interface WindowsIdentity {
  appId?: string
  icon?: string
}

/** 输入只作为 JSON 数据传入 PowerShell，不将应用名和路径拼接成可执行脚本。 */
function identityInput(value: object) {
  return (
    "$inputData = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" +
    Buffer.from(JSON.stringify(value), 'utf8').toString('base64') +
    "')) | ConvertFrom-Json\n"
  )
}

/** 配置值用于文件名和应用注册表子键，拒绝路径分隔符及无效标识。 */
function validateIdentity(brand: Pick<Brand, 'appId' | 'appName'>) {
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,127}$/.test(brand.appId) ||
    !brand.appName.trim() ||
    /[\\/:*?"<>|]/.test(brand.appName) ||
    Array.from(brand.appName).some((char) => char.charCodeAt(0) < 32) ||
    /[. ]$/.test(brand.appName)
  )
    throw Error('INVALID_APP_IDENTITY')
}

/** 读取快捷方式属性及当前用户 COM/应用身份信息，不注册或发送通知。 */
export async function inspectIdentity(
  brand: Pick<Brand, 'appId' | 'appName'>,
  run = runHelper,
): Promise<IdentityRegistration> {
  validateIdentity(brand)
  const script =
    identityInput({ appId: brand.appId, appName: brand.appName, clsid: toastActivatorClsid }) +
    String.raw`
$ErrorActionPreference = 'Stop'
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) ($inputData.appName + '.lnk')
$result = @{ shortcut = $shortcut; shortcutExists = (Test-Path -LiteralPath $shortcut -PathType Leaf) }
if ($result.shortcutExists) {
  $shell = New-Object -ComObject Shell.Application
  $folder = $shell.NameSpace((Split-Path -Parent $shortcut))
  $item = $folder.ParseName((Split-Path -Leaf $shortcut))
  if (-not $item) { throw 'Shortcut property store unavailable' }
  $result.appId = [string]$item.ExtendedProperty('System.AppUserModel.ID')
  $raw = $item.ExtendedProperty('System.AppUserModel.ToastActivatorCLSID')
  if ($raw -is [byte[]]) { $result.activator = ([Guid]::new($raw)).ToString('B') }
  elseif ($raw) {
    try { $result.activator = ([Guid]$raw).ToString('B') } catch {}
  }
  $link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
  $result.target = $link.TargetPath
}
$serverKey = 'Software\Classes\CLSID\' + $inputData.clsid + '\LocalServer32'
$server = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($serverKey)
if ($server) { try { $result.server = [string]$server.GetValue('') } finally { $server.Dispose() } }
$appKey = 'Software\Classes\AppUserModelId\' + $inputData.appId
$app = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($appKey)
if ($app) {
  try {
    $result.customActivator = [string]$app.GetValue('CustomActivator')
    $result.displayName = [string]$app.GetValue('DisplayName')
    $result.iconUri = [string]$app.GetValue('IconUri')
  } finally { $app.Dispose() }
}
$result | ConvertTo-Json -Compress
`
  return JSON.parse(await runWindowsScript(script, run)) as IdentityRegistration
}

function samePath(left: string | undefined, right: string) {
  return Boolean(
    left &&
    path.win32.normalize(left.replace(/^"(.*)"$/, '$1')).toLowerCase() ===
      path.win32.normalize(right).toLowerCase(),
  )
}

function sameClsid(value: string | undefined) {
  return value?.toLowerCase() === toastActivatorClsid
}

/** 快捷方式属性、实际 COM 服务路径均正确，才复用已有的应用身份。 */
export function validRegistration(
  registration: IdentityRegistration,
  brand: Pick<Brand, 'appId'>,
  helper: string,
) {
  return (
    registration.shortcutExists &&
    registration.appId === brand.appId &&
    sameClsid(registration.activator) &&
    samePath(registration.target, helper) &&
    samePath(registration.server, helper)
  )
}

/** 只维护调用方 AppUserModelID 的显示信息和 CustomActivator，不自行创建 COM 服务。 */
async function configureIdentity(
  brand: Brand,
  icon: string,
  helper: string,
  run: typeof runHelper,
) {
  const script =
    identityInput({
      appId: brand.appId,
      appName: brand.appName,
      icon,
      helper,
      clsid: toastActivatorClsid,
    }) +
    String.raw`
$ErrorActionPreference = 'Stop'
$root = [Microsoft.Win32.Registry]::CurrentUser
# Native -install 负责注册共享 CLSID；只在确认为本组件路径时修正带空格的 LocalServer32 引号。
$server = $root.OpenSubKey(('Software\Classes\CLSID\' + $inputData.clsid + '\LocalServer32'), $true)
if (-not $server) { throw 'Native COM server missing' }
try {
  $registered = [string]$server.GetValue('')
  if ($registered.Trim('"') -ine $inputData.helper) { throw 'Native COM server mismatch' }
  if (-not $registered.StartsWith('"') -and $registered.Contains(' ')) {
    $server.SetValue('', ('"' + $inputData.helper + '"'), [Microsoft.Win32.RegistryValueKind]::String)
  }
} finally { $server.Dispose() }
# Windows 官方非打包应用通知注册方式：显示信息与 CustomActivator 必须保持一致。
$app = $root.CreateSubKey(('Software\Classes\AppUserModelId\' + $inputData.appId))
try {
  $app.SetValue('DisplayName', [string]$inputData.appName)
  $app.SetValue('IconUri', [string]$inputData.icon)
  $app.SetValue('CustomActivator', [string]$inputData.clsid)
} finally { $app.Dispose() }
`
  await runWindowsScript(script, run)
}

/**
 * 复用 SnoreToast -install 创建快捷方式与 COM 激活注册。
 * 已存在的快捷方式会被原生工具直接跳过，所以仅在确认属于本应用时备份并重建；
 * 不覆盖名称相同的其他应用，重建失败时恢复旧快捷方式。
 */
export async function registerIdentity(
  brand: Brand,
  helper: string,
  icon: string,
  run = runHelper,
) {
  const previous = await inspectIdentity(brand, run)
  if (!previous.shortcut) throw Error('WINDOWS_SHORTCUT_PATH_UNAVAILABLE')
  if (previous.shortcutExists && previous.appId !== brand.appId)
    throw Error('WINDOWS_SHORTCUT_IDENTITY_CONFLICT')
  let registration = previous
  if (!validRegistration(previous, brand, helper)) {
    const backup = previous.shortcut + '.' + randomUUID() + '.bak'
    if (previous.shortcutExists) await rename(previous.shortcut, backup)
    try {
      await run(helper, ['-install', previous.shortcut, helper, brand.appId])
      registration = await inspectIdentity(brand, run)
      if (!validRegistration(registration, brand, helper))
        throw Error('WINDOWS_NATIVE_REGISTRATION_INVALID')
    } catch (error) {
      await rm(previous.shortcut, { force: true })
      if (previous.shortcutExists) await rename(backup, previous.shortcut)
      throw error
    }
    if (previous.shortcutExists) await rm(backup, { force: true })
  }
  // 旧 RCM 注册只设置 DisplayName/IconUri，缺少 CustomActivator；不能据此断言按钮回调已就绪。
  if (
    !sameClsid(registration.customActivator) ||
    registration.displayName !== brand.appName ||
    !samePath(registration.iconUri, icon) ||
    (helper.includes(' ') && !registration.server?.startsWith('"'))
  ) {
    await configureIdentity(brand, icon, helper, run)
    registration = await inspectIdentity(brand, run)
  }
  if (
    !validRegistration(registration, brand, helper) ||
    !sameClsid(registration.customActivator) ||
    registration.displayName !== brand.appName ||
    !samePath(registration.iconUri, icon) ||
    (helper.includes(' ') && !registration.server?.startsWith('"'))
  ) {
    throw Error('WINDOWS_IDENTITY_VERIFICATION_FAILED')
  }
  return brand.appId
}

/** 生成品牌图标并准备独立应用身份。32 位旧组件不支持自定义身份的可靠点击回传。 */
export async function prepareIdentity(
  packageRoot: string,
  brand: Brand,
  logger?: NotifierOptions['logger'],
  arch = process.arch,
): Promise<WindowsIdentity> {
  validateIdentity(brand)
  const helper = path.join(
    packageRoot,
    'vendor',
    'snoreToast',
    arch === 'x64' ? 'snoretoast-x64.exe' : 'snoretoast-x86.exe',
  )
  const logo = await brand.logo()
  const revision = brandRevision(await readFile(helper), logo, 'notifier-windows-rounded-v2')
  await mkdir(brand.directory, { recursive: true })
  const icon = path.join(brand.directory, 'notification-' + revision + '.png')
  if (!(await exists(icon))) await writeFile(icon, await roundedPngIcon(logo, 128))
  if (arch !== 'x64') return { icon }
  try {
    const appId = await registerIdentity(brand, helper, icon)
    return { appId, icon }
  } catch (error) {
    logger?.('warn', 'notification.branding_failed', {
      code: 'WINDOWS_IDENTITY_FAILED',
      error: error instanceof Error ? error.message : String(error),
    })
    return { icon }
  }
}
