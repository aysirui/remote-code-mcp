import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { resolveAdapter } from './adapters'
import { SandboxError } from './errors'
import { absolutePath, contains, validatePolicy } from './policy'
import { discoverDefaultSharedPaths } from './resources'
import { discoverToolPaths } from './tools'
import type { FilesystemRule, SandboxPolicy } from './types'

/** 默认沙箱策略配置项，与业务审批无关；常用工具默认共享只读，其他资源须明确授权。 */
export interface DefaultPolicyOptions {
  cwd: string
  /** 默认允许出站访问远程 Git 仓库、包仓库等，不限制到 Git 协议。 */
  network?: 'allow' | 'deny'
  /** 用户明确授权的工具、SDK、只读资源路径。 */
  readPaths?: readonly string[]
  /** 用户明确确认可信的共享文件或目录；不根据项目类型自动信任。 */
  sharedPaths?: readonly string[]
  writePaths?: readonly string[]
  /** 由上层传入的保护目录；默认工具发现不得覆盖这些路径。 */
  protectedPaths?: readonly string[]
  /** 默认发现并共享只读授权常用工具；高安全场景可关闭。 */
  includeTools?: boolean
  /** 默认识别工作区内标准安装的共享依赖；可独立关闭。 */
  includeSharedResources?: boolean
}

/** 根据工作目录生成可审阅的默认策略快照，不加载 SDK，不探测原生依赖，不创建文件。 */
export async function createPolicy(options: DefaultPolicyOptions): Promise<SandboxPolicy> {
  const cwd = await fs.realpath(absolutePath(options.cwd))
  if (
    !(await fs.stat(cwd)).isDirectory() ||
    cwd === path.parse(cwd).root ||
    contains(cwd, os.homedir()) ||
    cwd === '/tmp'
  )
    throw new SandboxError(
      'SANDBOX_INVALID_POLICY',
      '默认策略要求独立工作目录，不能授权整个用户目录、磁盘或宿主临时目录',
    )
  const rules: FilesystemRule[] = [{ path: cwd, access: 'write' }]
  for (const root of await resolveAdapter().systemReadPaths())
    rules.push({ path: root, access: 'read' })
  for (const value of options.readPaths ?? []) {
    const real = await fs.realpath(absolutePath(value))
    if (!rules.some((rule) => rule.access === 'read' && contains(rule.path, real)))
      rules.push({ path: real, access: 'read' })
  }
  for (const value of options.writePaths ?? []) {
    const real = await fs.realpath(absolutePath(value))
    if (real === path.parse(real).root || contains(real, os.homedir()) || real === '/tmp')
      throw new SandboxError('SANDBOX_INVALID_POLICY', '禁止授予宿主宽泛写入权限')
    rules.push({ path: real, access: 'write' })
  }
  for (const value of options.sharedPaths ?? []) {
    const real = await fs.realpath(absolutePath(value))
    if (real === path.parse(real).root || contains(real, os.homedir()) || real === cwd)
      throw new SandboxError(
        'SANDBOX_INVALID_POLICY',
        '共享路径必须是明确的独立资源，不能是整个工作区、用户目录或磁盘',
      )
    rules.push({ path: real, access: 'read', shared: true })
  }
  if (options.includeSharedResources !== false) {
    const candidates = await discoverDefaultSharedPaths(cwd, options.protectedPaths)
    for (const candidate of candidates) {
      // 工作区根的默认可写规则允许收紧子目录；其他显式规则优先。
      if (
        rules.some(
          (rule) =>
            rule.path !== cwd && (contains(rule.path, candidate) || contains(candidate, rule.path)),
        )
      )
        continue
      rules.push({ path: candidate, access: 'read', shared: true })
    }
  }
  if (options.includeTools !== false) {
    const candidates = await discoverToolPaths(cwd, {
      defaultsOnly: true,
      protectedPaths: options.protectedPaths,
    })
    // 显式规则优先，避免默认工具路径覆盖用户选择的读写或共享策略。
    for (const candidate of candidates) {
      if (
        rules.some(
          (rule) => contains(rule.path, candidate.path) || contains(candidate.path, rule.path),
        )
      )
        continue
      // 本机已识别的常用工具属于用户审阅的默认共享资源；兼容安装器创建的硬链接。
      // 仍由原生后端实施只读限制，文件身份及显式拒绝规则不放宽。
      rules.push({ path: candidate.path, access: 'read', shared: true })
    }
  }
  // Windows 自动目录初始化需要 Runtime 自身的 Node；与可选开发工具发现无关。
  if (process.platform === 'win32') {
    const executable = await fs.realpath(process.execPath)
    const protectedRoots = await Promise.all(
      (options.protectedPaths ?? []).map(async (value) => {
        const root = absolutePath(value)
        return fs.realpath(root).catch(() => root)
      }),
    )
    if (protectedRoots.some((root) => contains(root, executable)))
      throw new SandboxError('SANDBOX_INVALID_POLICY', 'Runtime Node 程序位于保护目录内')
    if (!rules.some((rule) => rule.access !== 'deny' && contains(rule.path, executable)))
      rules.push({ path: executable, access: 'read', shared: true })
  }
  return validatePolicy({
    filesystem: { baseline: 'native', rules },
    network: {
      egress: options.network ?? 'allow',
      ingress: 'deny',
      hostLoopback: 'deny',
      hostDns: options.network === 'deny' ? 'deny' : 'allow',
    },
    environment: {
      managedDirectories: true,
      inherit: 'minimal',
      set: {
        PATH: (process.env.PATH ?? process.env.Path ?? '')
          .split(path.delimiter)
          .filter((value) => path.isAbsolute(value))
          .join(path.delimiter),
        CI: '1',
      },
    },
  })
}
