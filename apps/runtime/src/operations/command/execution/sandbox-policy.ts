import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  sandbox,
  SandboxError,
  type SandboxPolicy,
  sandboxSettingsSchema,
  validatePolicy,
} from '@rcm/sandbox'

/** 根据本机设置、Runtime 私有目录和当前工作区创建执行策略。无效设置必须重新保存。 */
export async function validateRuntimeSandboxPolicy(
  input: unknown,
  dataDir: string,
  workspaceRoot: string,
): Promise<SandboxPolicy> {
  const parsed = sandboxSettingsSchema.safeParse(input)
  if (!parsed.success)
    throw new SandboxError('SANDBOX_INVALID_POLICY', '沙箱设置无效，请在本机重新保存命令沙箱设置')
  const settings = parsed.data
  const extra = settings.additionalPaths ?? []
  const denied = settings.protectedPaths ?? []
  // 只接受授权时指定的真实路径，防止后续目录联接把已保存授权指向其他位置。
  for (const value of [...extra.map((item) => item.path), ...denied]) {
    if (
      (process.platform === 'win32' && !/^[A-Za-z]:[\\/]/.test(value)) ||
      !path.isAbsolute(value) ||
      value.split(/[\\/]/).includes('..') ||
      path.relative(value, await fs.realpath(value)) !== ''
    )
      throw new SandboxError(
        'SANDBOX_INVALID_POLICY',
        '请使用真实绝对路径，不能包含链接或上级目录：' + value,
      )
  }
  // 禁止把整个用户目录及其祖先当成额外开发资源。
  if (extra.some((item) => contains(item.path, os.homedir())))
    throw new SandboxError('SANDBOX_INVALID_POLICY', '不能授权整个用户目录或其祖先')
  const runtime = await fs.realpath(dataDir)
  const protectedPaths = [runtime, ...denied]
  // 仅添加存在的凭据路径，原生后端要求每条文件规则都有实际目标。
  for (const name of ['.ssh', '.aws', '.gnupg', '.kube', '.git-credentials', '.npmrc', '.netrc']) {
    const file = path.join(os.homedir(), name)
    try {
      const real = await fs.realpath(file)
      protectedPaths.push(real)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  const policy = await sandbox.createPolicy({
    cwd: workspaceRoot,
    protectedPaths,
    network: settings.allowNetwork === false ? 'deny' : 'allow',
    readPaths: extra.filter((item) => item.access === 'read').map((item) => item.path),
    writePaths: extra.filter((item) => item.access === 'write').map((item) => item.path),
  })
  // SDK 生成的路径已规范化，仍禁止通过额外目录、父目录或工具授权访问 Runtime 数据。
  for (const rule of policy.filesystem.rules) {
    if (contains(rule.path, runtime) || contains(runtime, rule.path))
      throw new SandboxError('SANDBOX_INVALID_POLICY', '沙箱不得授权 Runtime 本地数据目录或其祖先')
  }
  policy.filesystem.rules = [
    ...policy.filesystem.rules,
    ...protectedPaths.map((target) => ({ path: target, access: 'deny' as const })),
  ]
  if (settings.allowHostLoopback)
    policy.network = { ...policy.network, hostLoopback: 'allow', ingress: 'allow' }
  policy.environment = {
    ...policy.environment,
    set: { ...policy.environment?.set, ...settings.environment },
  }
  return validatePolicy(policy)
}

/** 判断目标是否在授权目录内，包含目录本身。 */
function contains(parent: string, child: string) {
  const relative = path.relative(parent, child)
  return (
    !relative ||
    (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
  )
}
