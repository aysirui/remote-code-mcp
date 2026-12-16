import path from 'node:path'

import { z } from 'zod'

import { SandboxError } from './errors'
import type { EnvironmentPolicy, SandboxPolicy } from './types'

const action = z.enum(['allow', 'deny'])
const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
const text = z.string().refine((value) => !value.includes('\0'))
/** 严格配置 Schema，不允许未知字段被忽略。 */
const policySchema = z.strictObject({
  filesystem: z.strictObject({
    baseline: z.enum(['strict', 'native']).optional(),
    rules: z.array(
      z.strictObject({
        path: text.min(1),
        access: z.enum(['read', 'write', 'deny']),
        shared: z.literal(true).optional(),
      }),
    ),
  }),
  network: z
    .strictObject({
      egress: action.optional(),
      ingress: action.optional(),
      hostLoopback: action.optional(),
      hostDns: action.optional(),
    })
    .optional(),
  environment: z
    .strictObject({
      managedDirectories: z.literal(true).optional(),
      inherit: z.enum(['none', 'minimal']).optional(),
      include: z.array(envName).optional(),
      exclude: z.array(envName).optional(),
      set: z.record(envName, text).optional(),
    })
    .optional(),
  resources: z
    .strictObject({
      memoryBytes: z.number().int().positive().optional(),
      cpuCount: z.number().int().positive().optional(),
    })
    .optional(),
})

/** 仅允许本机明确绝对路径，不解释 glob、UNC、设备路径或父路径段。 */
export function absolutePath(value: string): string {
  if (
    !path.isAbsolute(value) ||
    /[\0*?[\]]/.test(value) ||
    value.split(/[\\/]/).includes('..') ||
    (process.platform === 'win32' && !/^[A-Za-z]:[\\/]/.test(value))
  )
    throw new SandboxError('SANDBOX_INVALID_POLICY', '沙箱要求明确的本机绝对路径')
  return path.resolve(value)
}

/** 路径比较遵循当前系统路径分隔符和 Windows 大小写约定。 */
export function contains(parent: string, child: string): boolean {
  const relative = path.relative(parent, child)
  return (
    relative === '' ||
    (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
  )
}

/** 归一化规则并拒绝权限冲突；deny 不可被任何子规则重新打开。 */
export function validatePolicy(input: unknown): SandboxPolicy {
  const result = policySchema.safeParse(input)
  if (!result.success)
    throw new SandboxError('SANDBOX_INVALID_POLICY', '沙箱策略格式无效', result.error)
  const policy = result.data
  const rules = new Map<string, (typeof policy.filesystem.rules)[number]>()
  for (const rule of policy.filesystem.rules) {
    const normalized = absolutePath(rule.path)
    const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized
    const previous = rules.get(key)
    if (rule.shared && (rule.access !== 'read' || policy.filesystem.baseline !== 'native'))
      throw new SandboxError(
        'SANDBOX_INVALID_POLICY',
        '共享资源仅允许在原生基础权限模式下配置为只读',
      )
    if (previous && (previous.access !== rule.access || previous.shared !== rule.shared))
      throw new SandboxError('SANDBOX_INVALID_POLICY', '同一路径存在冲突权限')
    rules.set(key, { ...rule, path: normalized })
  }
  const normalized = [...rules.values()].sort((a, b) => a.path.localeCompare(b.path))
  for (const parent of normalized) {
    for (const child of normalized) {
      if (parent === child || !contains(parent.path, child.path)) continue
      if (
        (parent.access === 'deny' && child.access !== 'deny') ||
        (parent.access === 'read' && child.access === 'write')
      )
        throw new SandboxError('SANDBOX_INVALID_POLICY', '子路径不能扩大父路径权限')
    }
  }
  if (policy.environment?.managedDirectories) {
    const managed = new Set(['HOME', 'TMPDIR', 'TMP', 'TEMP', 'USERPROFILE', 'LOCALAPPDATA'])
    const names = [
      ...(policy.environment.include ?? []),
      ...(policy.environment.exclude ?? []),
      ...Object.keys(policy.environment.set ?? {}),
    ]
    if (names.some((name) => managed.has(name.toUpperCase())))
      throw new SandboxError(
        'SANDBOX_INVALID_POLICY',
        '自动管理的目录变量不能同时手动配置、继承或排除',
      )
  }
  buildEnvironment(policy.environment)
  if (policy.resources && Object.keys(policy.resources).length)
    throw new SandboxError('SANDBOX_UNSUPPORTED_POLICY', '当前实现不支持 CPU 或内存限额')
  return { ...policy, filesystem: { ...policy.filesystem, rules: normalized } }
}

// 仅允许非凭据类的少量运行变量；未知变量不允许通过 include/set 绕过。
const minimal = [
  'PATH',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'TERM',
  'SYSTEMROOT',
  'LOCALAPPDATA',
  ...(process.platform === 'win32' ? ['PATHEXT'] : []),
]
const explicit = new Set([
  ...minimal,
  'CI',
  'NODE_ENV',
  'GIT_TERMINAL_PROMPT',
  'GIT_PAGER',
  'GIT_CONFIG_NOSYSTEM',
  'HOME',
  'TMP',
  'TEMP',
  'TMPDIR',
  'USERPROFILE',
])
/** 构建完全替换的环境，不将宿主 process.env 或 SDK 默认环境透传。 */
export function buildEnvironment(policy: EnvironmentPolicy = {}): Record<string, string> {
  const result: Record<string, string> = Object.create(null)
  const canonical = (key: string) => (process.platform === 'win32' ? key.toUpperCase() : key)
  const names = new Map(Object.entries(process.env).map(([key, value]) => [canonical(key), value]))
  const excluded = new Set((policy.exclude ?? []).map(canonical))
  for (const key of [...(policy.include ?? []), ...Object.keys(policy.set ?? {})])
    if (!explicit.has(canonical(key)))
      throw new SandboxError('SANDBOX_INVALID_POLICY', '不允许授权未知或敏感环境变量')
  for (const name of [...(policy.inherit === 'none' ? [] : minimal), ...(policy.include ?? [])]) {
    const key = canonical(name)
    const value = names.get(key)
    if (!excluded.has(key) && value !== undefined) result[key] = value
  }
  for (const [name, value] of Object.entries(policy.set ?? {})) {
    const key = canonical(name)
    if (excluded.has(key))
      throw new SandboxError('SANDBOX_INVALID_POLICY', '环境变量 set 与 exclude 冲突')
    result[key] = value
  }
  return result
}
