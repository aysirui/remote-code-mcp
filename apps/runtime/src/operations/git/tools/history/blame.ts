import { ToolInputs } from '@rcm/protocol'

import { assertSafeRelativePath } from '../../../../workspace/filesystem/path-safety'
import { regularMode } from '../../core/pathspec'
import { bounded } from '../../core/result'
import type { GitSession } from '../../core/session'
import { defineSessionQuery } from '../../core/session-operation'

export async function gitBlame(session: GitSession, raw: unknown) {
  const settings = session.settings
  const input = ToolInputs['git.blame'].parse(raw)
  assertSafeRelativePath(input.path)
  const hash = await session.ref(input.ref)
  const entry = (await session.tree(hash)).find((item) => item.path === input.path)
  if (!entry || !regularMode(entry.mode)) throw Error('GIT_UNSAFE_TREE')
  // 将请求区间限制在实际文件行数内，避免短文件的默认查询失败。
  const blob = await session.run(['cat-file', 'blob', entry.hash], settings.gitDiffLimitBytes)
  const total = blob ? blob.split('\n').length - (blob.endsWith('\n') ? 1 : 0) : 0
  if (input.startLine > total)
    return { lines: [], complete: true, truncated: false, skippedCount: 0 }
  const endLine = Math.min(total, input.startLine + input.limit - 1)
  // 禁用文本转换和跨文件复制检测，只针对指定提交中的普通文件。
  const stdout = await session.run(
    [
      'blame',
      '--line-porcelain',
      '--no-textconv',
      '-L',
      input.startLine + ',' + endLine,
      hash,
      '--',
      input.path,
    ],
    settings.gitDiffLimitBytes,
  )
  const lines: Array<{ line: number; hash: string; author: string; text: string }> = []
  let current = { line: 0, hash: '', author: '', text: '' }
  for (const line of stdout.split('\n')) {
    const match = /^([a-f0-9]{40,64}) \d+ (\d+)(?: \d+)?$/.exec(line)
    if (match) current = { line: Number(match[2]), hash: match[1], author: '', text: '' }
    else if (line.startsWith('author ')) current.author = line.slice(7, 307)
    else if (line.startsWith('\t')) lines.push({ ...current, text: line.slice(1) })
  }
  const { items, ...state } = bounded(lines, input.limit, settings.gitDiffLimitBytes)
  return { lines: items, ...state }
}

export const gitBlameOperation = defineSessionQuery('git.blame', gitBlame)
