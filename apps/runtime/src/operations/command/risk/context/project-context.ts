import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

/** 只读取授权项目内的有限元数据，不运行包管理器、插件或配置代码。 */
export class ProjectContext {
  readonly evidence = new Map<string, string>()
  private remaining = 256
  private remainingBytes = 4 * 1024 * 1024
  private readonly manifests = new Map<string, Manifest | undefined>()
  constructor(readonly root: string) {}

  /** 只接受真实路径仍位于工作区内的文件或目录；不跟随外部依赖链接。 */
  inside(target: string): string | undefined {
    try {
      const real = fs.realpathSync(target)
      const rel = path.relative(this.root, real)
      if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return
      return real
    } catch {
      return
    }
  }

  /** 新建路径也必须从已存在且仍位于工作区内的祖先目录解析。 */
  safePath(target: string): boolean {
    let current = target
    for (let depth = 0; depth < 32; depth++) {
      try {
        fs.lstatSync(current)
        return !!this.inside(current)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false
      }
      const parent = path.dirname(current)
      if (parent === current) return false
      current = parent
    }
    return false
  }

  /** 固定预算内读取常规元数据并记录内容指纹；不读取任意源码或秘密配置。 */
  read(file: string): string | undefined {
    if (--this.remaining < 0) return
    const actual = this.inside(file)
    if (!actual) return
    let fd: number | undefined
    try {
      if (!fs.statSync(actual).isFile()) return
      fd = fs.openSync(actual, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK)
      const stat = fs.fstatSync(fd)
      if (!stat.isFile() || stat.size > 256 * 1024 || stat.size > this.remainingBytes) return
      this.remainingBytes -= stat.size
      const buffer = Buffer.alloc(stat.size + 1)
      const size = fs.readSync(fd, buffer, 0, buffer.length, 0)
      if (size !== stat.size) return
      const data = buffer.subarray(0, size)
      this.evidence.set(file, actual + ':' + createHash('sha256').update(data).digest('hex'))
      return data.toString('utf8')
    } catch {
      return
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
    }
  }

  /** 项目 manifest 只作为风险证据，不作为信任授权。 */
  manifest(dir: string): Manifest | undefined {
    if (this.manifests.has(dir)) return this.manifests.get(dir)
    let result: Manifest | undefined
    const text = this.read(path.join(dir, 'package.json'))
    if (text) {
      try {
        const data: unknown = JSON.parse(text)
        if (data && typeof data === 'object' && !Array.isArray(data)) result = data as Manifest
      } catch {
        // 无法解析时由上层要求审批。
      }
    }
    this.manifests.set(dir, result)
    return result
  }

  /** 记录实际入口的文件标识及时间，不加载或运行入口。 */
  identity(file: string): string | undefined {
    try {
      const stat = fs.statSync(file, { bigint: true })
      if (!stat.isFile()) return
      const value = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
      this.evidence.set(file, value)
      return value
    } catch {
      return
    }
  }

  /** 支持明确的 workspace 目录和单层通配；复杂 glob、排除模式一律回退审批。 */
  members(): string[] | undefined {
    const manifest = this.manifest(this.root)
    const yaml = this.read(path.join(this.root, 'pnpm-workspace.yaml'))
    let patterns: unknown = manifest?.workspaces
    if (patterns && typeof patterns === 'object' && !Array.isArray(patterns))
      patterns = (patterns as { packages?: unknown }).packages
    if (yaml === undefined && fs.existsSync(path.join(this.root, 'pnpm-workspace.yaml'))) return
    if (yaml !== undefined) {
      const lines = yaml.split(/\r?\n/)
      const start = lines.findIndex((line) => /^packages:\s*$/.test(line))
      if (start < 0) return
      const values: string[] = []
      for (const line of lines.slice(start + 1)) {
        if (!line.trim() || line.trimStart().startsWith('#')) continue
        if (!/^\s/.test(line)) break
        const match = /^\s+-\s+['"]?([\w./*-]+)['"]?\s*$/.exec(line)
        if (!match) return
        values.push(match[1])
      }
      patterns = values
    }
    if (!Array.isArray(patterns) || patterns.length > 32) return
    const result = new Set<string>()
    for (const pattern of patterns) {
      if (typeof pattern !== 'string' || !/^[\w-]+(?:\/[\w-]+)*(?:\/\*)?$/.test(pattern)) return
      const wildcard = pattern.endsWith('/*')
      const base = this.inside(path.join(this.root, wildcard ? pattern.slice(0, -2) : pattern))
      if (!base) return
      try {
        const entries = wildcard ? fs.readdirSync(base, { withFileTypes: true }) : []
        // 链接目录可能被包管理器发现，无法完整核对时不自动执行跨工作区命令。
        if (entries.some((item) => item.isSymbolicLink())) return
        const dirs = wildcard
          ? entries.filter((item) => item.isDirectory()).map((item) => path.join(base, item.name))
          : [base]
        if (dirs.length > 64) return
        for (const dir of dirs) {
          if (this.inside(dir) !== dir) return
          if (this.manifest(dir)) result.add(dir)
          if (result.size > 64) return
        }
      } catch {
        return
      }
    }
    return [...result].sort()
  }
}

/** 仅访问包管理器的公开清单字段。 */
export interface Manifest {
  name?: string
  version?: string
  scripts?: Record<string, string>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  bin?: string | Record<string, string>
  workspaces?: unknown
}
