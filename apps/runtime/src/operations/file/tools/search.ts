import { DEFAULT_SETTINGS, type RuntimeSettings, ToolInputs } from '@rcm/protocol'

import { resolveContentPath } from '../../../workspace/filesystem/path-safety'
import type { LocalWorkspace } from '../../../workspace/state'
import type { OperationHandler } from '../../operation'
import { fileApprovalFingerprint } from '../approval/context'
import { searchWithRipgrep } from '../search/ripgrep'

/** 在授权范围内按固定文本搜索，匹配由 ripgrep 完成。 */
export async function searchChecked(
  w: LocalWorkspace,
  relative: string,
  query: string,
  settings: RuntimeSettings = DEFAULT_SETTINGS,
  deadline?: number,
) {
  return searchWithRipgrep(w, relative, query, settings, deadline)
}

export const fileSearchOperation = {
  async validate(w, raw) {
    await resolveContentPath(w, ToolInputs['file.search'].parse(raw).path)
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
  execute(w, raw, settings, { deadline }) {
    const p = ToolInputs['file.search'].parse(raw)
    return searchChecked(w, p.path, p.query, settings, deadline)
  },
} satisfies OperationHandler
