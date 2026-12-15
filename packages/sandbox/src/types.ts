import type { Readable, Writable } from 'node:stream'

import type { SandboxErrorCode } from './errors'

/** 文件系统资源权限，write 包含 read。 */
export type FilesystemAccess = 'read' | 'write' | 'deny'
/** 本机绝对路径及其访问权限。 */
export interface FilesystemRule {
  path: string
  access: FilesystemAccess
  /** 显式信任共享文件或目录的内容；仅 native 模式的只读规则允许。 */
  shared?: true
}
/** 未授权路径禁止访问；系统基础权限由实现明确报告。 */
export interface FilesystemPolicy {
  /** strict 默认拒绝；native 明确接受 SDK/操作系统固有基础权限，并保留显式规则。 */
  baseline?: 'strict' | 'native'
  rules: readonly FilesystemRule[]
}
export type NetworkAction = 'allow' | 'deny'
/** 独立的方向性网络授权，省略均为 deny。 */
export interface NetworkPolicy {
  egress?: NetworkAction
  ingress?: NetworkAction
  hostLoopback?: NetworkAction
  /** 明确授权宿主 DNS 转发服务；不授权其他宿主回环服务。默认禁止。 */
  hostDns?: NetworkAction
}
/** 仅从明确允许的环境变量中构造子进程环境。 */
export interface EnvironmentPolicy {
  /** 由沙箱分配私有 HOME、临时目录和 Windows 配置入口；不得与显式变量冲突。 */
  managedDirectories?: true
  inherit?: 'none' | 'minimal'
  include?: readonly string[]
  exclude?: readonly string[]
  set?: Readonly<Record<string, string>>
}
/** 资源策略保留扩展边界；首期不承诺 CPU 或内存限制。 */
export interface ResourcePolicy {
  memoryBytes?: number
  cpuCount?: number
}
/** 单次执行的资源边界，不包含业务审批或远程协议字段。 */
export interface SandboxPolicy {
  filesystem: FilesystemPolicy
  network?: NetworkPolicy
  environment?: EnvironmentPolicy
  resources?: ResourcePolicy
}
/** 结构化命令及执行限额。 */
export interface SandboxOptions {
  executable: string
  args?: readonly string[]
  cwd: string
  policy: SandboxPolicy
  timeoutMs?: number
  maxOutputBytes?: number
  signal?: AbortSignal
}
export interface SandboxIssue {
  code: SandboxErrorCode
  message: string
}
/** 能力为当前实现可提供的安全契约，不等同于 SDK 宣称的能力。 */
export interface SandboxCapabilities {
  filesystem: {
    defaultDeny: boolean
    nativeBaseline: boolean
    read: boolean
    write: boolean
    deny: boolean
    nestedRestrictions: boolean
  }
  network: {
    egress: readonly NetworkAction[]
    ingress: readonly NetworkAction[]
    hostLoopback: readonly NetworkAction[]
    hostDns: readonly NetworkAction[]
  }
  environment: { replace: boolean }
  resources: { memory: boolean; cpu: boolean }
  process: { streaming: boolean; treeTermination: boolean; timeout: boolean; cancellation: boolean }
  diagnostics: { violations: boolean; warnings: boolean }
}
export interface SandboxDetection {
  available: boolean
  platform: NodeJS.Platform
  arch: string
  capabilities: SandboxCapabilities
  implementation?: string
  backend?: string
  /** 原生后端不可消除的基础权限及限制，不等同于严格默认拒绝。 */
  warnings?: readonly string[]
  issues: SandboxIssue[]
}
/** 不根据 stderr 文本推断违规；未采集与已采集无违规是不同状态。 */
export interface SandboxDiagnostics {
  violations:
    | { status: 'unavailable' }
    | { status: 'reported'; entries: readonly { resource: string; operation: string }[] }
  warnings: readonly string[]
}
export interface SandboxExitResult {
  exitCode: number | null
  reason: 'exit' | 'signal' | 'timeout' | 'cancelled'
  diagnostics: SandboxDiagnostics
}
export interface SandboxResult extends SandboxExitResult {
  stdout: string
  stderr: string
  output: string
  truncated: boolean
}
/** 独立进程句柄；wait 可重复调用，dispose 等待清理而非后台释放。 */
export interface SandboxProcess {
  stdin?: Writable
  stdout: Readable
  stderr: Readable
  wait(): Promise<SandboxExitResult>
  kill(): Promise<void>
  dispose(): Promise<void>
}
