import fs from 'node:fs/promises'
import path from 'node:path'

import { assertNoSensitiveSegment, isDependencyDirectory } from '../../../workspace/filesystem/access-policy'

import {
  assertNotRuntimeData,
  assertSafeRelativePath,
  inspectWorkspacePath,
} from '../../../workspace/filesystem/path-safety'
import type { LocalWorkspace } from '../../../workspace/state'

/** 新建或移动允许目标缺失或为目录，但要求直接父目录存在。 */
export async function safeDestination(w: LocalWorkspace, requested: string) {
  assertSafeRelativePath(requested)
  const item = await inspectWorkspacePath(w, requested)
  if (!item.parentExists) throw item.missingError ?? Error('FILE_NOT_FOUND')
  return item.path
}

/** 移动和删除共用检查项预算。仅移动父目录时允许携带真实依赖目录，不跟随内部链接。 */
export async function verifyTree(source: string, maxEntries: number, operation: 'move' | 'delete') {
  let count = 0
  /** 检查当前项，只有源目录内部的依赖目录可以整体随行。 */
  async function visit(target: string) {
    const name = path.basename(target)
    const dependency =
      operation === 'move' && target !== source && isDependencyDirectory(name)
    if (!dependency) assertNoSensitiveSegment(target, [name])
    await assertNotRuntimeData(dependency ? { tree: target } : target)
    if (++count > maxEntries) throw Error('TOO_MANY_ENTRIES')
    const st = await fs.lstat(target)
    if (st.isSymbolicLink()) throw Error('SYMLINK_DENIED')
    // rename 保留依赖目录的受限名称，整棵子树只计一项，同名普通文件不享受例外。
    if (dependency) {
      if (!st.isDirectory())
        throw Object.assign(Error('SENSITIVE_PATH_DENIED'), {
          path: target,
          rule: 'dependency-directory-required',
          matchedSegment: name,
        })
      return
    }
    if (st.isFile() && st.nlink > 1) throw Error('HARD_DENY_HARDLINK')
    if (!st.isDirectory()) {
      if (!st.isFile()) throw Error('UNSUPPORTED_FILE_TYPE')
      return
    }
    for (const child of await fs.readdir(target)) {
      await visit(path.join(target, child))
    }
  }
  await visit(source)
}
