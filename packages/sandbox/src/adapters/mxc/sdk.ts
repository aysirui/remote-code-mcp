import type { Readable } from 'node:stream'

import { SandboxError } from '../../errors'
import type { SandboxProcess } from '../../types'

/** 内部只声明使用到的正式 V1 SDK 契约；可选依赖缺失时 Node 22 仍可构建及检测。 */
export interface MxcRequest {
  command: string
  workingDirectory: string
  environment: Record<string, string>
  inheritDefaultEnvironment: false
  containment: { type: 'process' }
  filesystem: { readonlyPaths: string[]; readwritePaths: string[]; deniedPaths: string[] }
  network: {
    egress: { default: 'allow' | 'deny' }
    ingress: { default: 'allow' | 'deny'; hostLoopback: 'allow' | 'deny' }
  }
  timeoutMs: number
  ui: { disable: boolean; clipboard: 'none'; allowInputInjection: false }
}
export interface MxcProcess {
  standardInput: SandboxProcess['stdin'] | null
  standardOutput: Readable | null
  standardError: Readable | null
  warnings: readonly string[]
  wait(): Promise<{ exitCode: number; timedOut: boolean }>
  kill(): void
  dispose(): void
}
interface MxcSdk {
  getPlatformSupport(): {
    isSupported: boolean
    reason?: string
    availableMethods: string[]
    unavailableReasons?: Record<string, string>
    bubblewrapNetwork?: { proxyEnforcement: 'supported' | 'unsupported'; warnings: string[] }
  }
  getAvailableBackends(): Array<{ backend: string; capabilities: string[]; warnings: string[] }>
  spawn(request: MxcRequest): Promise<MxcProcess>
}

/** 保留原生错误原因，便于本机诊断；远程 RPC 仅返回稳定错误码。 */
export function nativeFailure(message: string, cause: unknown): SandboxError {
  const detail = cause instanceof Error ? cause.message : String(cause)
  const hint = /native koffi module|koffi\.node|cannot find module.*koffi/i.test(detail)
    ? '；Koffi 原生模块缺失或无法加载；请停止占用模块的 Runtime/Node 进程后重新安装项目依赖并重启 Runtime'
    : ''
  return new SandboxError('SANDBOX_UNAVAILABLE', message + '：' + detail + hint, cause)
}

/** 不加载实验接口，也不在导入公共包时加载原生依赖。 */
async function loadSdk(): Promise<MxcSdk> {
  const major = Number(process.versions.node.split('.')[0])
  if (major < 24)
    throw new SandboxError('SANDBOX_UNAVAILABLE', 'MXC 1.2.0 要求 Node.js 24 或更高版本')
  try {
    const moduleName = '@microsoft/mxc-sdk/v1'
    return (await import(moduleName)) as MxcSdk
  } catch (cause) {
    throw nativeFailure('无法加载 MXC 1.2.0 SDK 或原生依赖', cause)
  }
}

/** SDK 决定实际后端，只有当前 OS 的原生 process 方法可用才启用。 */
export type NativeBackend = 'bubblewrap' | 'processcontainer' | 'seatbelt'
export interface NativeSupport {
  sdk: MxcSdk
  backend: NativeBackend
  egress: boolean
  denyPaths: boolean
  hostLoopback: boolean
}
export async function supportedSdk(): Promise<NativeSupport> {
  const backend = ({ linux: 'bubblewrap', win32: 'processcontainer', darwin: 'seatbelt' } as const)[
    process.platform as 'linux' | 'win32' | 'darwin'
  ]
  if (!backend) throw new SandboxError('SANDBOX_UNAVAILABLE', '当前操作系统没有 MXC 原生进程后端')
  const sdk = await loadSdk()
  let support: ReturnType<MxcSdk['getPlatformSupport']>
  try {
    support = sdk.getPlatformSupport()
  } catch (cause) {
    throw nativeFailure('MXC 环境检测失败', cause)
  }
  if (!support.isSupported || !support.availableMethods.includes(backend))
    throw new SandboxError(
      'SANDBOX_UNAVAILABLE',
      support.unavailableReasons?.[backend] || support.reason || `MXC ${backend} 不可用`,
    )
  let features: string[] = []
  if (backend === 'processcontainer') {
    try {
      const detected = sdk.getAvailableBackends().find((item) => item.backend === backend)
      if (!detected) throw Error('MXC 未报告 ProcessContainer 能力')
      features = detected.capabilities
    } catch (cause) {
      throw nativeFailure('无法确认 Windows 原生隔离能力', cause)
    }
  }
  return {
    sdk,
    backend,
    egress: backend !== 'bubblewrap' || support.bubblewrapNetwork?.proxyEnforcement === 'supported',
    denyPaths: backend !== 'processcontainer' || features.includes('filesystemDeniedPaths'),
    hostLoopback:
      backend === 'seatbelt' ||
      (backend === 'processcontainer' && features.includes('ingressHostLoopbackAllow')),
  }
}
