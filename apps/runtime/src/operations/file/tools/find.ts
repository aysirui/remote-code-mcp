import path from 'node:path'

import { Minimatch } from 'minimatch'

import { type RuntimeSettings, ToolInputs } from '@rcm/protocol'

import { resolveSafe } from '../../../workspace/filesystem/path-safety'
import type { LocalWorkspace } from '../../../workspace/state'
import type { OperationHandler } from '../../operation'
import { filePathApproval } from '../approval/context'
import { SearchScope } from '../search/candidates'

/** 名称契约只支持 * 和 ?，其余通配语法按字面处理；匹配交给成熟 glob 库。 */
async function findPaths(
  w: LocalWorkspace,
  input: ReturnType<(typeof ToolInputs)['file.find']['parse']>,
  settings: RuntimeSettings,
) {
  await resolveSafe(w, input.path, false, 'metadata')
  const pattern = input.pattern.replace(/[[\]]/g, '\\$&')
  const matcher = new Minimatch(pattern, {
    nocase: !input.caseSensitive,
    dot: true,
    nobrace: true,
    noext: true,
    noglobstar: true,
    nonegate: true,
    nocomment: true,
    platform: 'linux',
  })
  const scope = new SearchScope(settings)
  const value: { path: string; type: 'file' | 'directory' }[] = []
  for await (const { relative, stat } of scope.walk(w, input.path)) {
    const type = stat.isDirectory() ? 'directory' : 'file'
    if (relative === '.' || (input.type !== 'all' && input.type !== type)) continue
    if (!matcher.match(path.posix.basename(relative))) continue
    value.push({ path: relative, type })
    if (value.length >= settings.searchMaxResults) {
      scope.truncated = true
      break
    }
  }
  return scope.result(value)
}

export const fileFindOperation = {
  async validate(w, raw) {
    await resolveSafe(w, ToolInputs['file.find'].parse(raw).path, false, 'metadata')
  },
  approval(w, raw) {
    const p = ToolInputs['file.find'].parse(raw)
    return filePathApproval(w, p.path, '按名称查找文件和目录', true)
  },
  execute(w, raw, settings) {
    return findPaths(w, ToolInputs['file.find'].parse(raw), settings)
  },
} satisfies OperationHandler
