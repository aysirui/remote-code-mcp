import fs from 'node:fs/promises'
import path from 'node:path'

import { DEFAULT_SETTINGS, type RuntimeSettings, ToolInputs } from '@rcm/protocol'

import {
  assertSafeRelativePath,
  resolveContentPath,
} from '../../../workspace/filesystem/path-safety'
import type { LocalWorkspace } from '../../../workspace/state'
import type { OperationHandler } from '../../operation'
import { fileApprovalFingerprint } from '../approval/context'
import { safeDestination, verifyTree } from '../core/mutation-path'

/** 同工作区移动文件或目录，不覆盖目标、不支持跨设备拷贝或目录合并。 */
export async function moveChecked(
  w: LocalWorkspace,
  from: string,
  to: string,
  settings: RuntimeSettings = DEFAULT_SETTINGS,
) {
  // 移动的源、目标均不能为工作区根目录，使用统一的路径安全规则。
  assertSafeRelativePath(from)
  assertSafeRelativePath(to)
  if (from === to) throw Error('INVALID_MOVE')
  const source = await resolveContentPath(w, from, 'mutation')
  if (source === (await fs.realpath(w.root))) throw Error('WORKSPACE_ROOT_PROTECTED')
  const target = await safeDestination(w, to)
  if (target === source || target.startsWith(source + path.sep)) throw Error('INVALID_MOVE')
  await verifyTree(source, settings.fileMutationMaxEntries, 'move')
  try {
    await fs.lstat(target)
    throw Error('DESTINATION_EXISTS')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
  await fs.rename(source, target)
  return { from, to, moved: true }
}

export const fileMoveOperation = {
  async validate(w, raw) {
    const p = ToolInputs['file.move'].parse(raw)
    assertSafeRelativePath(p.from)
    assertSafeRelativePath(p.to)
    await resolveContentPath(w, p.from, 'mutation')
    await safeDestination(w, p.to)
  },
  async approval(w, raw) {
    const p = ToolInputs['file.move'].parse(raw)
    assertSafeRelativePath(p.from)
    assertSafeRelativePath(p.to)
    const preview = '移动或重命名本地文件/目录，不覆盖目标'
    return {
      path: p.from + ' → ' + p.to,
      preview,
      fingerprint: await fileApprovalFingerprint(w, p.from),
      externalDetails: '源路径：' + p.from + '\n目标路径：' + p.to + '\n' + preview,
    }
  },
  execute(w, raw, settings) {
    const p = ToolInputs['file.move'].parse(raw)
    return moveChecked(w, p.from, p.to, settings)
  },
} satisfies OperationHandler
