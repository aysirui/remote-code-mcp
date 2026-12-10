import fs from 'node:fs/promises'
import path from 'node:path'

import { DEFAULT_SETTINGS, type RuntimeSettings, ToolInputs } from '@rcm/protocol'

import { decodeUtf8, readFileBytes } from '../../../workspace/io'
import { isSensitive, resolveSafe } from '../../../workspace/path-safety'
import type { LocalWorkspace } from '../../../workspace/state'
import type { OperationHandler } from '../../operation'
import { fileApprovalFingerprint } from '../approval/context'

/**
 * 在已授权工作区内按区分大小写的文本包含规则搜索，返回相对路径、行号和匹配文本。
 * @param w 已通过请求访问权限校验的本机工作区；路径与文件读取仍执行安全检查。
 * @param relative 搜索起点相对于工作区根目录的路径，可为文件或目录。
 * @param query 要匹配的原始文本，不解释为正则表达式。
 * @returns 匹配数量、行长度、路径数量和单文件大小由有效运行配置限制。
 */
export async function searchChecked(
  w: LocalWorkspace,
  relative: string,
  query: string,
  settings: RuntimeSettings = DEFAULT_SETTINGS,
) {
  await resolveSafe(w, relative)
  const matches: Array<{
    /** 匹配文件相对于工作区根目录的路径。 */
    path: string
    /** 从 1 开始的匹配行号。 */
    line: number
    /** 匹配行的前 250 个字符。 */
    text: string
  }> = []
  const visited = new Set<string>()
  let count = 0
  let truncated = false
  let skippedCount = 0
  const warnings = new Map<string, number>()
  function skip(code: string) {
    skippedCount++
    warnings.set(code, (warnings.get(code) ?? 0) + 1)
  }
  /** 遍历工作区相对路径，跳过不允许读取的文件并遵守搜索数量限制。 */
  async function visit(relative: string) {
    if (++count > settings.searchMaxPaths || matches.length >= settings.searchMaxResults) {
      truncated = true
      return
    }
    let current: string
    try {
      current = await resolveSafe(w, relative)
    } catch (error) {
      skip(
        error instanceof Error && error.message === 'HARD_DENY_HARDLINK'
          ? 'HARD_DENY_HARDLINK'
          : 'FILE_SEARCH_SKIPPED',
      )
      return
    }
    if (visited.has(current)) return
    visited.add(current)
    const stat = await fs.lstat(current)
    if (stat.isFile()) {
      let source: string
      try {
        source = decodeUtf8(await readFileBytes(w, relative, settings.searchMaxFileBytes))
      } catch (error) {
        if (error instanceof Error && error.message === 'INVALID_UTF8') return
        skip(
          error instanceof Error && error.message === 'FILE_TOO_LARGE'
            ? 'FILE_TOO_LARGE'
            : 'FILE_SEARCH_SKIPPED',
        )
        return
      }
      for (const [i, line] of source.split('\n').entries()) {
        if (line.includes(query)) {
          if (line.length > settings.searchMaxLineLength) truncated = true
          matches.push({
            path: relative,
            line: i + 1,
            text: line.slice(0, settings.searchMaxLineLength),
          })
        }
        if (matches.length >= settings.searchMaxResults) {
          truncated = true
          break
        }
      }
    } else if (stat.isDirectory()) {
      for (const child of await fs.readdir(current, { withFileTypes: true })) {
        if (isSensitive(child.name) || child.isSymbolicLink()) continue
        await visit(path.posix.join(relative, child.name))
        if (matches.length >= settings.searchMaxResults || count > settings.searchMaxPaths) {
          truncated = true
          break
        }
      }
    }
  }
  await visit(relative)
  return {
    value: matches,
    complete: !truncated && skippedCount === 0,
    truncated,
    skippedCount,
    warnings: [...warnings].map(([code, count]) => ({ code, count })),
  }
}

export const fileSearchOperation = {
  async validate(w, raw) {
    await resolveSafe(w, ToolInputs['file.search'].parse(raw).path)
  },
  async approval(w, raw) {
    const p = ToolInputs['file.search'].parse(raw)
    return {
      path: p.path,
      fingerprint: await fileApprovalFingerprint(w, p.path),
      preview: '在工作区内搜索文本：' + p.query,
      externalDetails: '路径：' + p.path + '\n搜索词仅本机可见。',
    }
  },
  execute(w, raw, settings) {
    const p = ToolInputs['file.search'].parse(raw)
    return searchChecked(w, p.path, p.query, settings)
  },
} satisfies OperationHandler
