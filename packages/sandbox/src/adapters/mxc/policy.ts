import fs from 'node:fs/promises'
import path from 'node:path'

import { SandboxError } from '../../errors'
import { buildEnvironment, contains, validatePolicy } from '../../policy'
import { managedTemporaryRoot } from '../../temporary'
import type { SandboxPolicy } from '../../types'

import { assertLocalGrant, systemReadPaths } from './filesystem'
import type { NativeBackend, NativeSupport } from './sdk'
import { resolveBootstrapExecutable } from './windows-bootstrap'

/** 固有基础权限由用户显式接受；严格策略不因平台差异而降级。 */
export function baselineWarnings(backend: NativeBackend, policy?: SandboxPolicy): string[] {
  const shared = policy?.filesystem.rules.some((rule) => rule.shared)
    ? ['共享只读资源允许读取已信任的外部硬链接内容；共享范围不是严格隔离边界，不允许修改共享资源。']
    : []
  if (backend === 'processcontainer')
    return [
      'Windows 原生 ACL（ALL_APPLICATION_PACKAGES）可额外授权文件访问；native 策略不保证全局默认拒绝。',
      'Windows 为控制台程序兼容性保留 UI 子系统；仍请求禁止剪贴板与输入注入，不承诺完全 UI 隔离。',
      'Windows 原生隔离可能拒绝创建符号链接或目录联接；目录可读写不代表具备链接创建能力。',
      ...shared,
    ]
  if (backend === 'seatbelt')
    return ['macOS Seatbelt 固定系统路径和设备权限、全局元数据访问不受普通白名单限制。', ...shared]
  return ['Linux Bubblewrap 固有系统只读挂载及私有设备、临时目录由 MXC 管理。', ...shared]
}

export async function preparePolicy(
  input: unknown,
  support: NativeSupport,
): Promise<SandboxPolicy> {
  const policy = validatePolicy(input)
  const { backend, egress } = support
  const native = policy.filesystem.baseline === 'native'
  const environment = buildEnvironment(policy.environment)
  if (
    backend === 'processcontainer' &&
    native &&
    (!environment.SYSTEMROOT ||
      (!policy.environment?.managedDirectories && !environment.LOCALAPPDATA))
  )
    throw new SandboxError(
      'SANDBOX_UNSUPPORTED_POLICY',
      'Windows MXC 需要显式提供 LOCALAPPDATA 和 SYSTEMROOT 环境变量',
    )
  if (!native && backend !== 'bubblewrap')
    throw new SandboxError(
      'SANDBOX_UNSUPPORTED_POLICY',
      '当前原生后端无法保证严格默认拒绝；使用原生基础权限时需明确设置 filesystem.baseline: native',
    )
  if (!support.denyPaths && policy.filesystem.rules.some((rule) => rule.access === 'deny'))
    throw new SandboxError('SANDBOX_UNSUPPORTED_POLICY', '当前 Windows PSEC 不支持显式拒绝路径')
  const network = policy.network
  if (
    backend === 'bubblewrap' &&
    (network?.ingress === 'allow' || network?.hostLoopback === 'allow')
  )
    throw new SandboxError('SANDBOX_UNSUPPORTED_POLICY', 'MXC Bubblewrap 不支持开放入站或宿主回环')
  if (network?.hostLoopback === 'allow' && !support.hostLoopback)
    throw new SandboxError('SANDBOX_UNSUPPORTED_POLICY', '当前原生后端不支持开放宿主回环')
  if (network?.hostLoopback === 'allow' && network.ingress !== 'allow')
    throw new SandboxError('SANDBOX_UNSUPPORTED_POLICY', '开放宿主回环需要同时允许入站')
  if (network?.egress === 'allow') {
    if (!egress) throw new SandboxError('SANDBOX_UNSUPPORTED_POLICY', '缺少 MXC 网络隔离依赖')
    if (backend === 'bubblewrap' && network.hostDns !== 'allow')
      throw new SandboxError(
        'SANDBOX_UNSUPPORTED_POLICY',
        'Bubblewrap 出站包含宿主 DNS 转发，需明确授权 network.hostDns',
      )
  } else if (network?.hostDns === 'allow') {
    throw new SandboxError('SANDBOX_UNSUPPORTED_POLICY', '全禁出站策略不能独立启用宿主 DNS 转发')
  }
  // 非 Linux 不提供独立 DNS 转发控制；不能把显式要求禁止 DNS 的联网策略静默扩大。
  if (backend !== 'bubblewrap' && network?.egress === 'allow' && network.hostDns !== 'allow')
    throw new SandboxError(
      'SANDBOX_UNSUPPORTED_POLICY',
      '原生网络后端不能单独禁止 DNS；联网需明确允许 hostDns',
    )
  await managedTemporaryRoot(policy)
  if (backend === 'processcontainer' && policy.environment?.managedDirectories)
    await resolveBootstrapExecutable(policy)
  const baseline = await systemReadPaths()
  const rules = policy.filesystem.rules
  const same = (a: string, b: string) => contains(a, b) && contains(b, a)
  for (const rule of rules) {
    if (
      rule.path === path.parse(rule.path).root ||
      (backend !== 'processcontainer' &&
        ['/proc', '/dev', '/sys', '/run'].some((root) => contains(root, rule.path)))
    )
      throw new SandboxError('SANDBOX_UNSUPPORTED_POLICY', '不允许授权宿主根目录或特殊系统文件系统')
    const real = await fs.realpath(rule.path)
    if (rule.shared) {
      const stat = await fs.lstat(rule.path)
      if (!stat.isDirectory() && !stat.isFile())
        throw new SandboxError('SANDBOX_INVALID_POLICY', '共享只读规则必须指向真实文件或目录')
    }
    if (!same(real, rule.path))
      throw new SandboxError('SANDBOX_UNSUPPORTED_POLICY', '规则必须采用真实路径，不接受路径别名')
    if (baseline.some((root) => contains(root, rule.path) || contains(rule.path, root))) {
      if (rule.shared)
        throw new SandboxError('SANDBOX_INVALID_POLICY', '系统基础路径不需要共享规则')
      if (
        backend === 'bubblewrap' &&
        (!baseline.some((root) => same(root, rule.path)) || rule.access !== 'read')
      )
        throw new SandboxError(
          'SANDBOX_UNSUPPORTED_POLICY',
          '不能扩大或局部修改 MXC 固定基础只读挂载',
        )
      if (rule.access === 'write')
        throw new SandboxError('SANDBOX_UNSUPPORTED_POLICY', '禁止扩大系统基础路径写入权限')
      continue
    }
    // 仅扫描最外层授权树；子规则的权限已参与同一别名验证。
    if (
      rule.access !== 'deny' &&
      !rules.some(
        (parent) => parent !== rule && parent.access !== 'deny' && contains(parent.path, rule.path),
      )
    )
      await assertLocalGrant(rule.path, rules)
  }
  if (
    backend === 'bubblewrap' &&
    !native &&
    baseline.some((root) => !rules.some((rule) => same(rule.path, root) && rule.access === 'read'))
  )
    throw new SandboxError(
      'SANDBOX_UNSUPPORTED_POLICY',
      '必须显式授权 MXC 基础只读路径：' + baseline.join(', '),
    )
  return policy
}
