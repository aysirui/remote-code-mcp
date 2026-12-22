import { ToolInputs, type ToolOutput } from '@rcm/protocol'

import {
  inspectWorkspacePath,
  resolveExistingPath,
} from '../../../workspace/filesystem/path-safety'
import type { LocalWorkspace } from '../../../workspace/state'
import type { OperationHandler } from '../../operation'
import { filePathApproval } from '../approval/context'

/** 查询安全路径的类型与大小，不读取内容；目录省略字节数。 */
export async function statWorkspaceFile(
  w: LocalWorkspace,
  relative: string,
): Promise<ToolOutput<'file.stat'>> {
  const { stat, missingError } = await inspectWorkspacePath(w, relative, 'read')
  if (!stat) throw missingError ?? Error('FILE_NOT_FOUND')
  if (stat.isDirectory()) return { path: relative, type: 'directory' }
  if (!stat.isFile()) throw Error('NOT_REGULAR_FILE')
  return { path: relative, type: 'file', size: stat.size }
}

export const fileStatOperation = {
  async validate(w, raw) {
    const { path } = ToolInputs['file.stat'].parse(raw)
    await resolveExistingPath(w, path)
  },
  approval(w, raw) {
    const { path } = ToolInputs['file.stat'].parse(raw)
    return filePathApproval(w, path, '读取文件属性', true)
  },
  execute(w, raw) {
    return statWorkspaceFile(w, ToolInputs['file.stat'].parse(raw).path)
  },
} satisfies OperationHandler
