import fs from 'node:fs/promises'
import path from 'node:path'

import { SandboxError, type SandboxPolicy, validatePolicy } from '@rcm/sandbox'

/** Runtime 的运行目录统一由 Sandbox 管理。旧默认值只在精确匹配时移除，
 * 非默认自定义目录仍需用户明确移除，不静默改变其配置。
 */
export function runtimeManagedPolicy(input: unknown, workspaceRoot: string): SandboxPolicy {
  const policy = validatePolicy(input)
  const environment = policy.environment ?? {}
  const managedNames = new Set(['HOME', 'TMPDIR', 'TMP', 'TEMP', 'USERPROFILE', 'LOCALAPPDATA'])
  const set = { ...environment.set }
  if (!environment.managedDirectories) {
    for (const [name, value] of Object.entries(set)) {
      const key = name.toUpperCase()
      if (!managedNames.has(key)) continue
      const previousDefault =
        (path.isAbsolute(value) && path.relative(workspaceRoot, value) === '') ||
        (process.platform === 'linux' && value === '/tmp' && ['HOME', 'TMPDIR'].includes(key))
      if (previousDefault) delete set[name]
    }
  }
  return validatePolicy({
    ...policy,
    environment: { ...environment, set, managedDirectories: true },
  })
}

/** Runtime 的设备凭据和本地管理数据永不纳入子进程的资源授权。 */
export async function validateRuntimeSandboxPolicy(
  input: unknown,
  dataDir: string,
  workspaceRoot: string,
): Promise<SandboxPolicy> {
  const policy = runtimeManagedPolicy(input, workspaceRoot)
  const root = path.resolve(dataDir)
  const real = await fs.realpath(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return root
    throw error
  })
  const contains = (parent: string, child: string) => {
    const relative = path.relative(parent, child)
    return (
      !relative ||
      (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
    )
  }
  for (const rule of policy.filesystem.rules) {
    if (rule.access === 'deny') continue
    const candidate = await fs.realpath(rule.path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return rule.path
      throw error
    })
    if (
      [root, real].some(
        (protectedPath) => contains(candidate, protectedPath) || contains(protectedPath, candidate),
      )
    )
      throw new SandboxError('SANDBOX_INVALID_POLICY', '沙箱不得授权 Runtime 本地数据目录或其祖先')
  }
  if (
    policy.filesystem.baseline === 'native' &&
    !policy.filesystem.rules.some((rule) => rule.access === 'deny' && contains(rule.path, real))
  ) {
    return validatePolicy({
      ...policy,
      filesystem: {
        ...policy.filesystem,
        rules: [...policy.filesystem.rules, { path: real, access: 'deny' }],
      },
    })
  }
  return policy
}
