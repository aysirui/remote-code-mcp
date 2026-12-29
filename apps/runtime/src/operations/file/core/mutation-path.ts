import fs from 'node:fs/promises'
import path from 'node:path'

import {
  assertNoSensitiveSegment,
  isDependencyDirectory,
} from '../../../workspace/filesystem/access-policy'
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
  /** 检查当前项，移动父目录时保留真实依赖目录的整体移动优化；显式移动依赖仍逐项校验。 */
  async function visit(target: string) {
    const name = path.basename(target)
    const dependency = operation === 'move' && target !== source && isDependencyDirectory(name)
    assertNoSensitiveSegment(target, [name])
    await assertNotRuntimeData(dependency ? { tree: target } : target)
    if (++count > maxEntries) throw Error('TOO_MANY_ENTRIES')
    const st = await fs.lstat(target)
    if (st.isSymbolicLink()) throw Error('SYMLINK_DENIED')
    // rename 不跟随内部链接且保留原目录名称；同名普通文件按通常规则处理。
    if (dependency && st.isDirectory()) return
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
