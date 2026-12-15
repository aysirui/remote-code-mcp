import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { SandboxError } from './errors'
import { absolutePath, contains } from './policy'
import type { SandboxPolicy } from './types'

const cleanupInterval = 10 * 60 * 1000
const pending = new Set<TemporaryDirectory>()
let timer: NodeJS.Timeout | undefined
let sweeping = false

interface TemporaryDirectory {
  path: string
  dev: bigint
  ino: bigint
  birthtimeNs: bigint
}

/** 仅删除本进程实际创建且已确认可释放的目录。禁止跟随重解析点或替换后的根。 */
async function removeOwned(directory: TemporaryDirectory): Promise<void> {
  const stat = await fs
    .lstat(directory.path, { bigint: true })
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
  if (!stat) return
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    stat.dev !== directory.dev ||
    stat.ino !== directory.ino ||
    stat.birthtimeNs !== directory.birthtimeNs
  )
    throw new SandboxError('SANDBOX_CLEANUP_FAILED', '临时目录身份发生变化，拒绝自动删除')
  const real = await fs.realpath(directory.path)
  if (!contains(real, directory.path) || !contains(directory.path, real))
    throw new SandboxError('SANDBOX_CLEANUP_FAILED', '临时目录存在路径别名，拒绝自动删除')
  // Node 的 rm 使用 lstat 处理符号链接/目录联接；不通过链接递归目标。
  await fs.rm(directory.path, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 })
}

export async function retryCleanup() {
  if (sweeping) return
  sweeping = true
  try {
    for (const directory of pending) {
      try {
        await removeOwned(directory)
        pending.delete(directory)
      } catch {
        // 不对未知身份的目录扩大清理范围；后续仅重试同一个对象。
      }
    }
  } finally {
    sweeping = false
    if (!pending.size && timer) {
      clearInterval(timer)
      timer = undefined
    }
  }
}

async function release(directory: TemporaryDirectory) {
  try {
    await removeOwned(directory)
    pending.delete(directory)
  } catch (cause) {
    pending.add(directory)
    timer ??= setInterval(() => void retryCleanup(), cleanupInterval).unref()
    throw new SandboxError(
      'SANDBOX_CLEANUP_FAILED',
      '沙箱临时目录清理失败，已安排本进程定期重试',
      cause,
    )
  }
}

/** 只验证目录来源及冲突；detect 不分配临时文件。 */
export async function managedTemporaryRoot(policy: SandboxPolicy): Promise<string | undefined> {
  if (!policy.environment?.managedDirectories || process.platform === 'linux') return undefined
  const root = await fs.realpath(absolutePath(os.tmpdir())).catch((cause) => {
    throw new SandboxError('SANDBOX_UNSUPPORTED_POLICY', '系统临时目录不可用', cause)
  })
  if (
    !(await fs.stat(root)).isDirectory() ||
    root === path.parse(root).root ||
    contains(root, os.homedir())
  )
    throw new SandboxError('SANDBOX_UNSUPPORTED_POLICY', '系统临时目录范围过大或不是目录')
  // 不在工作区、显式禁止目录或已有授权目录内创建运行数据。
  if (policy.filesystem.rules.some((rule) => contains(rule.path, root)))
    throw new SandboxError(
      'SANDBOX_UNSUPPORTED_POLICY',
      '系统临时目录与已有文件规则冲突，请检查宿主 TEMP 设置',
    )
  return root
}

export interface ExecutionDirectories {
  path?: string
  environment: Record<string, string>
  release(): Promise<void>
}

/** 创建请求私有目录，不授予整个 Temp，不修改全局 process.env。
 * Linux 使用 MXC 的私有 /tmp，避免将宿主临时目录映射进沙箱。
 */
export async function createExecutionDirectories(
  policy: SandboxPolicy,
  environment: Record<string, string>,
): Promise<ExecutionDirectories> {
  if (!policy.environment?.managedDirectories) return { environment, release: async () => {} }
  const values = { ...environment }
  for (const name of ['HOME', 'TMPDIR', 'TMP', 'TEMP', 'USERPROFILE', 'LOCALAPPDATA'])
    delete values[name]
  if (process.platform === 'linux') {
    return {
      environment: { ...values, HOME: '/tmp', TMPDIR: '/tmp', TMP: '/tmp', TEMP: '/tmp' },
      release: async () => {},
    }
  }
  const root = await managedTemporaryRoot(policy)
  if (!root) throw new SandboxError('SANDBOX_UNSUPPORTED_POLICY', '无法分配系统临时目录')
  const created = await fs.mkdtemp(path.join(root, 'rcm-sandbox-'))
  const stat = await fs.lstat(created, { bigint: true })
  const directory = { path: created, dev: stat.dev, ino: stat.ino, birthtimeNs: stat.birthtimeNs }
  try {
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new SandboxError('SANDBOX_UNSUPPORTED_POLICY', '无法确认沙箱临时目录')
    if (
      policy.filesystem.rules.some(
        (rule) => contains(rule.path, created) || contains(created, rule.path),
      )
    )
      throw new SandboxError('SANDBOX_UNSUPPORTED_POLICY', '临时目录与已有文件规则冲突')
    if (process.platform !== 'win32') await fs.chmod(created, 0o700)
    const home = path.join(created, 'home')
    const temp = path.join(created, 'temp')
    await fs.mkdir(home)
    await fs.mkdir(temp)
    Object.assign(values, { HOME: home, TMPDIR: temp, TMP: temp, TEMP: temp })
    if (process.platform === 'win32') {
      const profile = path.join(created, 'profile')
      await fs.mkdir(profile)
      // PSEC 可能将 LOCALAPPDATA/TEMP 重写为 AppContainer 配置目录。
      Object.assign(values, { USERPROFILE: home, LOCALAPPDATA: profile })
    }
    let released: Promise<void> | undefined
    return { path: created, environment: values, release: () => (released ??= release(directory)) }
  } catch (cause) {
    await release(directory)
    throw cause
  }
}
