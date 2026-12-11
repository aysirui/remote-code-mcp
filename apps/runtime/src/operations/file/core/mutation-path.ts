import fs from 'node:fs/promises'
import path from 'node:path'

import {
  assertNotRuntimeData,
  assertSafeRelativePath,
  isSensitive,
  resolveSafe,
} from '../../../workspace/filesystem/path-safety'
import type { LocalWorkspace } from '../../../workspace/state'

/**
 * 验证新建/移动目标。与 resolveSafe 的区别是允许末端尚不存在或为目录，
 * 但父目录必须存在且所有已存在路径段不得是符号链接。
 */
export async function safeDestination(w: LocalWorkspace, requested: string) {
  assertSafeRelativePath(requested)
  const parts = requested.split('/')
  const parent = parts.slice(0, -1).join('/') || '.'
  const parentPath = await resolveSafe(w, parent)
  if (!(await fs.lstat(parentPath)).isDirectory()) throw Error('NOT_DIRECTORY')
  const target = path.join(parentPath, parts[parts.length - 1])
  await assertNotRuntimeData(target)
  // 父目录已通过授权解析，末段已校验为单一安全名称，无须再次解析工作区根目录。
  return target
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
