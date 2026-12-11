import fs from 'node:fs/promises'
import path from 'node:path'

import {
  assertNotRuntimeData,
  assertSafeRelativePath,
  inspectWorkspacePath,
  isSensitive,
} from '../../../workspace/filesystem/path-safety'
import type { LocalWorkspace } from '../../../workspace/state'

/** 新建或移动允许目标缺失或为目录，但要求直接父目录存在。 */
export async function safeDestination(w: LocalWorkspace, requested: string) {
  assertSafeRelativePath(requested)
  const item = await inspectWorkspacePath(w, requested)
  if (!item.parentExists) throw item.missingError ?? Error('FILE_NOT_FOUND')
  return item.path
}

/** 拒绝破坏性操作处理链接、敏感路径、以及超大目录树。 */
export async function verifyTree(target: string, maxEntries: number, budget = { count: 0 }) {
  await assertNotRuntimeData(target)
  if (++budget.count > maxEntries) throw Error('TOO_MANY_ENTRIES')
  const st = await fs.lstat(target)
  if (st.isSymbolicLink()) throw Error('SYMLINK_DENIED')
  if (st.isFile() && st.nlink > 1) throw Error('HARD_DENY_HARDLINK')
  if (!st.isDirectory()) {
    if (!st.isFile()) throw Error('UNSUPPORTED_FILE_TYPE')
    return
  }
  for (const child of await fs.readdir(target)) {
    if (isSensitive(child)) throw Error('SENSITIVE_PATH_DENIED')
    await verifyTree(path.join(target, child), maxEntries, budget)
  }
}
