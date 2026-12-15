import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { SandboxError } from './errors'
import { absolutePath, contains } from './policy'

/** 根据实际文件身份发现候选资源；候选不是授权，也不能证明内容可信。 */
export interface SharedPathCandidate {
  path: string
  files: number
}

/** 在已选工作区内扫描，不跟随符号链接，不读取文件内容，不探测包管理器。
 * 同一文件的全部硬链接都位于工作区时不生成建议。按首级分支合并至共同祖先，
 * 单个对象建议精确文件路径，绝不将整个工作区作为共享候选。
 */
export async function discoverSharedPaths(cwd: string): Promise<SharedPathCandidate[]> {
  const root = await fs.realpath(absolutePath(cwd))
  const rootStat = await fs.lstat(root, { bigint: true })
  if (
    !rootStat.isDirectory() ||
    root === path.parse(root).root ||
    contains(root, os.homedir()) ||
    root === '/tmp'
  )
    throw new SandboxError('SANDBOX_INVALID_POLICY', '请选择独立工作目录')
  const identities = new Map<string, { count: bigint; paths: string[] }>()
  const pending = [root]
  while (pending.length) {
    const batch = pending.splice(-32)
    const children = await Promise.all(
      batch.map(async (entry) => {
        const stat = await fs.lstat(entry, { bigint: true })
        if (stat.isSymbolicLink() || stat.dev !== rootStat.dev) return []
        if (stat.isDirectory())
          return (await fs.readdir(entry)).map((child) => path.join(entry, child))
        if (stat.isFile() && stat.nlink > 1n) {
          const key = String(stat.dev) + ':' + String(stat.ino)
          const prior = identities.get(key)
          if (prior) {
            if (prior.count !== stat.nlink)
              throw new SandboxError(
                'SANDBOX_UNSUPPORTED_POLICY',
                '扫描期间文件链接数量发生变化，请重试',
              )
            prior.paths.push(entry)
          } else identities.set(key, { count: stat.nlink, paths: [entry] })
        }
        return []
      }),
    )
    for (const entries of children) pending.push(...entries)
  }
  const candidates = new Map<string, SharedPathCandidate>()
  for (const item of identities.values()) {
    if (BigInt(item.paths.length) >= item.count) continue
    for (const file of item.paths) {
      const first = path.relative(root, file).split(path.sep)[0]
      const key = process.platform === 'win32' ? first.toLowerCase() : first
      const current = candidates.get(key)
      if (!current) {
        candidates.set(key, { path: file, files: 1 })
        continue
      }
      while (!contains(current.path, file)) current.path = path.dirname(current.path)
      current.files++
    }
  }
  return [...candidates.values()]
    .filter((item) => item.path !== root)
    .sort((a, b) => a.path.localeCompare(b.path))
}

/** 标准工具管理的依赖资源；与业务项目及原生隔离后端无关。
 * 只识别明确的安装布局，不将任意源码硬链接或整个用户缓存视为可信资源。
 */
export async function discoverDefaultSharedPaths(
  cwd: string,
  protectedPaths: readonly string[] = [],
): Promise<string[]> {
  const root = await fs.realpath(absolutePath(cwd))
  const protectedRoots = await Promise.all(
    protectedPaths.map(async (value) => {
      const absolute = absolutePath(value)
      return fs.realpath(absolute).catch(() => absolute)
    }),
  )
  const result: string[] = []
  const verified = async (relative: string, directory: boolean) => {
    const value = path.join(root, relative)
    try {
      const stat = await fs.lstat(value)
      if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile())) return
      const real = await fs.realpath(value)
      if (!contains(value, real) || !contains(real, value)) return
      if (protectedRoots.some((item) => contains(item, real) || contains(real, item))) return
      return real
    } catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return
      throw error
    }
  }
  const add = async (relative: string) => {
    const real = await verified(relative, true)
    if (real && !result.some((item) => contains(item, real))) result.push(real)
  }

  // pnpm 默认虚拟存储：同时要求项目锁文件、安装元数据及虚拟存储锁文件。
  // 不跟随自定义目录链接，也不自动授予全局 content-addressable store。
  if (
    (await verified('pnpm-lock.yaml', false)) &&
    (await verified('node_modules/.modules.yaml', false)) &&
    (await verified('node_modules/.pnpm/lock.yaml', false))
  )
    await add('node_modules/.pnpm')

  // Python/uv/Conda 的标准本地环境：只授权第三方包目录，不将整个环境、
  // 解释器目录或用户缓存变为共享规则。任意同名普通目录不触发默认授权。
  for (const environment of ['.venv', 'venv', '.conda']) {
    if (!(await verified(environment, true))) continue
    if (
      !(await verified(path.join(environment, 'pyvenv.cfg'), false)) &&
      !(await verified(path.join(environment, 'conda-meta', 'history'), false))
    )
      continue
    await add(path.join(environment, 'Lib', 'site-packages'))
    const lib = await verified(path.join(environment, 'lib'), true)
    if (!lib) continue
    for (const entry of await fs.readdir(lib, { withFileTypes: true })) {
      if (entry.isDirectory() && /^python\d+(?:\.\d+)*$/.test(entry.name))
        await add(path.join(environment, 'lib', entry.name, 'site-packages'))
    }
  }
  return result.sort((a, b) => a.localeCompare(b))
}
