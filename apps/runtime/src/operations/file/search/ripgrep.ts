import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'

import type { RuntimeSettings } from '@rcm/protocol'

import { decodeUtf8, readFileBytes } from '../../../workspace/filesystem/io'
import {
  assertSafeHardlinks,
  assertWorkspaceRoot,
  resolveContentPath,
} from '../../../workspace/filesystem/path-safety'
import type { LocalWorkspace } from '../../../workspace/state'

import { type SearchCandidate, SearchScope } from './candidates'

const exec = promisify(execFile)

/** 按文件分组的匹配行号；正文只从已校验的 UTF-8 文件中取出，保持原 RPC 行内容语义。 */
async function matchLines(
  root: string,
  candidates: SearchCandidate[],
  query: string,
  limit: number,
  deadline: number,
) {
  // 原生动态加载 ESM 分发包，只在正文搜索时初始化搜索二进制。
  const { rgPath } = await import('@vscode/ripgrep')
  const remaining = deadline - Date.now()
  if (remaining <= 0) throw Error('REQUEST_EXPIRED')
  const args = [
    '--no-config',
    '--no-ignore',
    '--hidden',
    '--no-follow',
    '--color',
    'never',
    '--fixed-strings',
    '--case-sensitive',
    '--encoding',
    'none',
    '--text',
    '--line-number',
    '--with-filename',
    '--no-heading',
    '--null',
    '--max-count',
    String(limit),
    '-e',
    query,
    '--',
    ...new Set(candidates.map(({ filename }) => filename)),
  ]
  let stdout: string
  try {
    // 固定发行包入口，不从 PATH 查找 rg，不启动 Shell；参数只包含已核验普通文件。
    // 正文和文件名均为有界输入，限制输出及执行时间。
    ;({ stdout } = await exec(rgPath, args, {
      cwd: root,
      windowsHide: true,
      timeout: remaining,
      maxBuffer: 32 * 1024 * 1024,
      env: { SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP },
    }))
  } catch (error) {
    if ((error as { code?: number }).code === 1) return new Map<string, number[]>()
    // 不向调用者暴露 rg 输出、绝对路径或系统异常。
    throw Error('FILE_OPERATION_FAILED', { cause: error })
  }
  const allowed = new Set(
    candidates.map(({ filename }) => path.relative(root, filename).split(path.sep).join('/')),
  )
  const result = new Map<string, number[]>()
  for (const record of stdout.split('\n')) {
    const separator = record.indexOf('\0')
    if (separator < 0) continue
    const relative = path
      .relative(root, path.resolve(root, record.slice(0, separator)))
      .split(path.sep)
      .join('/')
    const number = /^(\d+):/.exec(record.slice(separator + 1))
    if (!allowed.has(relative) || !number) continue
    const lines = result.get(relative) ?? []
    lines.push(Number(number[1]))
    result.set(relative, lines)
  }
  return result
}

/** rg 执行固定文本匹配；RCM 只负责候选授权、UTF-8 契约和结果限额。
 * 不将目录或未经验证的链接交给 rg，不允许外部配置及忽略文件改变授权范围。
 */
export async function searchWithRipgrep(
  w: LocalWorkspace,
  relative: string,
  query: string,
  settings: RuntimeSettings,
  deadline = Date.now() + 60_000,
) {
  const root = await assertWorkspaceRoot(w)
  await resolveContentPath(w, relative)
  const scope = new SearchScope(settings)
  const matches: { path: string; line: number; text: string }[] = []
  let batch: SearchCandidate[] = []
  let batchBytes = 0
  let argLength = 0

  async function flush() {
    if (!batch.length) return
    const candidates = batch
    batch = []
    batchBytes = 0
    argLength = 0
    // 原契约只匹配单行固定文本；换行及 NUL 不可能匹配有效 UTF-8 文本行。
    if (query.includes('\n') || query.includes('\0')) return
    const linesByPath = await matchLines(
      root,
      candidates,
      query,
      settings.searchMaxResults - matches.length,
      deadline,
    )
    for (const { relative, filename } of candidates) {
      const lines = linesByPath.get(path.relative(root, filename).split(path.sep).join('/'))
      if (!lines?.length) continue
      let source: string
      try {
        // 仅对有匹配的文件复核完整 UTF-8，拒绝二进制、非法编码及变化的文件。
        source = decodeUtf8(await readFileBytes(w, relative, settings.searchMaxFileBytes))
      } catch (error) {
        if (error instanceof Error && error.message === 'INVALID_UTF8') continue
        scope.skip(
          error instanceof Error && error.message === 'FILE_TOO_LARGE'
            ? 'FILE_TOO_LARGE'
            : 'FILE_SEARCH_SKIPPED',
        )
        continue
      }
      const textLines = source.split('\n')
      for (const line of lines) {
        const text = textLines[line - 1]
        if (text === undefined || !text.includes(query)) continue
        if (text.length > settings.searchMaxLineLength) scope.truncated = true
        matches.push({ path: relative, line, text: text.slice(0, settings.searchMaxLineLength) })
        if (matches.length >= settings.searchMaxResults) {
          scope.truncated = true
          return
        }
      }
    }
  }

  for await (const candidate of scope.walk(w, relative)) {
    if (Date.now() >= deadline) throw Error('REQUEST_EXPIRED')
    if (!candidate.stat.isFile()) continue
    if (candidate.stat.size > settings.searchMaxFileBytes) {
      scope.skip('FILE_TOO_LARGE')
      continue
    }
    try {
      // 元数据遍历不会验证硬链接；读取正文之前必须验证完整关联范围。
      await assertSafeHardlinks(w, candidate.filename, candidate.stat)
    } catch (error) {
      scope.skip(
        error instanceof Error && error.message === 'HARD_DENY_HARDLINK'
          ? 'HARD_DENY_HARDLINK'
          : 'FILE_SEARCH_SKIPPED',
      )
      continue
    }
    // 控制 Windows argv 长度及单次原始输入规模，避免为每个文件启动进程。
    const length = candidate.filename.length * 2 + 8
    if (
      batch.length &&
      (batch.length >= 128 ||
        argLength + length > 12_000 ||
        batchBytes + candidate.stat.size > 8 * 1024 * 1024)
    ) {
      await flush()
      if (matches.length >= settings.searchMaxResults) break
    }
    batch.push(candidate)
    argLength += length
    batchBytes += candidate.stat.size
  }
  if (matches.length < settings.searchMaxResults) await flush()
  return scope.result(matches)
}
