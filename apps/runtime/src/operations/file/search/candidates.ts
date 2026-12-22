import type { Stats } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'

import type { RuntimeSettings } from '@rcm/protocol'

import { isDependencyDirectory, isSensitive } from '../../../workspace/filesystem/access-policy'
import { inspectWorkspacePath } from '../../../workspace/filesystem/path-safety'
import type { LocalWorkspace } from '../../../workspace/state'

export interface SearchCandidate {
  /** 已校验的工作区相对路径。 */
  relative: string
  /** 仅用于候选类型、大小和内容访问检查。 */
  stat: Stats
  /** 已核验的真实文件路径，用于原生搜索，避免将链接交给 rg。 */
  filename: string
}

/** 查找与正文搜索共享同一遍历预算和脱敏警告；不缓存跨请求授权或目录状态。 */
export class SearchScope {
  private visited = 0
  private readonly warnings = new Map<string, number>()
  truncated = false
  constructor(private readonly settings: RuntimeSettings) {}

  skip(code = 'FILE_SEARCH_SKIPPED') {
    this.warnings.set(code, (this.warnings.get(code) ?? 0) + 1)
  }

  /** 逐级验证路径，排除敏感名称和目录链接；不读取正文。
   * 目录查找必须包含空目录，不能只依赖 rg --files 的普通文件列表。
   */
  async *walk(w: LocalWorkspace, relative: string): AsyncGenerator<SearchCandidate> {
    if (this.visited >= this.settings.searchMaxPaths) {
      this.truncated = true
      return
    }
    this.visited++
    let target: string
    let stat: Stats
    try {
      const item = await inspectWorkspacePath(w, relative, 'read')
      if (!item.stat) {
        this.skip()
        return
      }
      target = item.path
      stat = item.stat
    } catch (error) {
      if (error instanceof Error && error.message === 'HARD_DENY_WORKSPACE_ROOT_CHANGED')
        throw error
      this.skip()
      return
    }
    if (stat.isSymbolicLink()) {
      this.skip()
      return
    }
    if (!stat.isFile() && !stat.isDirectory()) return
    yield { relative, stat, filename: target }
    if (!stat.isDirectory()) return
    let children
    try {
      children = await fs.readdir(target, { withFileTypes: true })
    } catch {
      this.skip()
      return
    }
    for (const child of children) {
      if (isSensitive(child.name) || child.isSymbolicLink()) continue
      // 默认遍历跳过依赖目录，显式指定依赖目录时允许搜索。
      if (isDependencyDirectory(child.name) && !relative.split('/').some(isDependencyDirectory))
        continue
      if (this.visited >= this.settings.searchMaxPaths) {
        this.truncated = true
        break
      }
      yield* this.walk(w, path.posix.join(relative, child.name))
    }
  }

  result<T>(value: T[]) {
    const warnings = [...this.warnings].map(([code, count]) => ({ code, count }))
    const skippedCount = warnings.reduce((sum, warning) => sum + warning.count, 0)
    return {
      value,
      complete: !this.truncated && skippedCount === 0,
      truncated: this.truncated,
      skippedCount,
      warnings,
    }
  }
}
