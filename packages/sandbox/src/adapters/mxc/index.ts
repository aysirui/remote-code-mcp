import fs from 'node:fs/promises'
import path from 'node:path'

import { SandboxError } from '../../errors'
import { absolutePath, buildEnvironment, contains, validatePolicy } from '../../policy'
import { createExecutionDirectories } from '../../temporary'
import type {
  SandboxCapabilities,
  SandboxDetection,
  SandboxOptions,
  SandboxPolicy,
  SandboxProcess,
} from '../../types'
import type { SandboxAdapter } from '../types'

import { commandLine, resolveCommand } from './command'
import { systemReadPaths } from './filesystem'
import { baselineWarnings, preparePolicy } from './policy'
import { wrapProcess } from './process'
import { type MxcProcess, type NativeSupport, supportedSdk } from './sdk'
import { bootstrapCommand, resolveBootstrapExecutable } from './windows-bootstrap'

export { commandLine } from './command'

function capabilities(support?: NativeSupport): SandboxCapabilities {
  const available = support !== undefined
  const egress = support?.egress ?? false
  const linux = support?.backend === 'bubblewrap'
  return {
    filesystem: {
      defaultDeny: available && linux,
      nativeBaseline: available,
      read: available,
      write: available,
      deny: support?.denyPaths ?? false,
      nestedRestrictions: available,
    },
    network: {
      egress: available ? (egress ? ['deny', 'allow'] : ['deny']) : [],
      ingress: available ? (linux ? ['deny'] : ['deny', 'allow']) : [],
      hostLoopback: available ? (support.hostLoopback ? ['deny', 'allow'] : ['deny']) : [],
      hostDns: available ? (egress ? ['deny', 'allow'] : ['deny']) : [],
    },
    environment: { replace: available },
    resources: { memory: false, cpu: false },
    process: {
      streaming: available,
      treeTermination: available,
      timeout: available,
      cancellation: available,
    },
    diagnostics: { violations: false, warnings: available },
  }
}

/** 每次检测重新检查配置；SDK 自身 Linux 探测缓存需要重启进程刷新，启动仍由 SDK 复核。 */
async function detect(policy?: SandboxPolicy): Promise<SandboxDetection> {
  let support: NativeSupport | undefined
  try {
    if (policy !== undefined) validatePolicy(policy)
    support = await supportedSdk()
    if (policy !== undefined) await preparePolicy(policy, support)
    return {
      available: true,
      platform: process.platform,
      arch: process.arch,
      capabilities: capabilities(support),
      backend: support.backend,
      warnings: baselineWarnings(support.backend, policy),
      implementation: 'mxc',
      issues: [],
    }
  } catch (cause) {
    const issue =
      cause instanceof SandboxError
        ? cause
        : new SandboxError('SANDBOX_UNAVAILABLE', '沙箱环境或路径验证失败', cause)
    return {
      available: false,
      platform: process.platform,
      arch: process.arch,
      capabilities: capabilities(support),
      backend: support?.backend,
      warnings: support ? baselineWarnings(support.backend, policy) : [],
      implementation: 'mxc',
      issues: [{ code: issue.code, message: issue.message }],
    }
  }
}

/** 执行使用请求私有策略及完全替换的环境；不存在宿主 spawn 回退。 */
async function spawn(options: SandboxOptions): Promise<SandboxProcess> {
  const policy = validatePolicy(options.policy)
  const args = [...(options.args ?? [])]
  // 校验原始 argv；真正的 executable 在资源策略验证后解析。
  commandLine(options.executable, args)
  const cwd = absolutePath(options.cwd)
  const signal = options.signal
  const timeoutMs = options.timeoutMs ?? 60_000
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 0xffffffff)
    throw new SandboxError('SANDBOX_INVALID_COMMAND', '执行超时必须为正整数毫秒')
  if (signal?.aborted) throw new SandboxError('SANDBOX_CANCELLED', '命令已取消')
  const support = await supportedSdk()
  const { sdk } = support
  try {
    await preparePolicy(policy, support)
  } catch (cause) {
    if (cause instanceof SandboxError) throw cause
    throw new SandboxError('SANDBOX_UNSUPPORTED_POLICY', '无法验证本地文件访问边界', cause)
  }
  const rules = policy.filesystem.rules
  const denied = (value: string) =>
    rules.some((rule) => rule.access === 'deny' && contains(rule.path, value))
  const allowed = (value: string) =>
    rules.some((rule) => rule.access !== 'deny' && contains(rule.path, value)) && !denied(value)
  const environment = buildEnvironment(policy.environment)
  const realCwd = await fs.realpath(cwd).catch(() => undefined)
  if (!realCwd || !contains(realCwd, cwd) || !contains(cwd, realCwd) || !allowed(cwd))
    throw new SandboxError('SANDBOX_INVALID_COMMAND', '工作目录必须是真实、明确授权的路径')
  // Windows 系统程序可使用原生基线已有的 ACL，不额外授予系统目录或 WinSxS 硬链接。
  const system =
    support.backend === 'processcontainer' &&
    policy.filesystem.baseline === 'native' &&
    process.env.SystemRoot
      ? await fs.realpath(path.join(process.env.SystemRoot, 'System32')).catch(() => undefined)
      : undefined
  const target = await resolveCommand(
    options.executable,
    args,
    environment,
    (value) => allowed(value) || (!!system && contains(system, value) && !denied(value)),
    system,
    denied,
  )
  if (signal?.aborted) throw new SandboxError('SANDBOX_CANCELLED', '命令已取消')
  const bootstrapExecutable =
    support.backend === 'processcontainer' && policy.environment?.managedDirectories
      ? await resolveBootstrapExecutable(policy)
      : undefined
  const directories = await createExecutionDirectories(policy, environment)
  let starting = false
  let native: MxcProcess
  try {
    const executionPolicy = directories.path
      ? validatePolicy({
          ...policy,
          filesystem: {
            ...policy.filesystem,
            rules: [...rules, { path: directories.path, access: 'write' }],
          },
        })
      : policy
    const executionRules = executionPolicy.filesystem.rules
    // 仅授权本次创建的空目录；不扫描或授权整个系统 Temp。
    if (signal?.aborted) throw new SandboxError('SANDBOX_CANCELLED', '命令已取消')
    const command =
      bootstrapExecutable && directories.path
        ? bootstrapCommand(bootstrapExecutable, directories.path, target)
        : target.command
    starting = true
    native = await sdk.spawn({
      containment: { type: 'process' },
      command,
      workingDirectory: cwd,
      environment: directories.environment,
      inheritDefaultEnvironment: false,
      filesystem: {
        readonlyPaths: executionRules
          .filter((rule) => rule.access === 'read')
          .map((rule) => rule.path),
        readwritePaths: executionRules
          .filter((rule) => rule.access === 'write')
          .map((rule) => rule.path),
        deniedPaths: executionRules
          .filter((rule) => rule.access === 'deny')
          .map((rule) => rule.path),
      },
      network: {
        egress: { default: policy.network?.egress ?? 'deny' },
        ingress: {
          default: policy.network?.ingress ?? 'deny',
          hostLoopback: policy.network?.hostLoopback ?? 'deny',
        },
      },
      timeoutMs,
      // Windows 禁用 Win32k 会导致常规控制台程序初始化失败；其他平台维持原限制。
      ui: {
        disable: support.backend !== 'processcontainer',
        clipboard: 'none',
        allowInputInjection: false,
      },
    })
  } catch (cause) {
    // 原生启动失败时无法证明不存在残留进程，不尝试删除其目录。
    if (!starting) {
      await directories.release()
      throw cause
    }
    throw new SandboxError(
      'SANDBOX_START_FAILED',
      'MXC 沙箱启动失败' +
        (directories.path ? '；临时目录保留以供确认原生状态后清理：' + directories.path : ''),
      cause,
    )
  }
  return wrapProcess(native, signal, baselineWarnings(support.backend, policy), directories.release)
}

/** 默认 MXC 实现；创建对象本身不加载 SDK。 */
export const mxcAdapter: SandboxAdapter = Object.freeze({ detect, spawn, systemReadPaths })
