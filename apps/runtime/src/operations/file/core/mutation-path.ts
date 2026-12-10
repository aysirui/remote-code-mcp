import fs from 'node:fs/promises'
import path from 'node:path'

import {
  assertNotRuntimeData,
  assertSafeRelativePath,
  isSensitive,
  resolveSafe,
} from '../../../workspace/path-safety'
import type { LocalWorkspace } from '../../../workspace/state'

/**
 * 验证新建/移动目标。与 resolveSafe 的区别是允许末端尚不存在或为目录，
 * 但父目录必须存在且所有已存在路径段不得是符号链接。
 */
export async function safeDestination(w: LocalWorkspace, requested: string) {
  assertSafeRelativePath(requested)
  if (
    !requested ||
    requested === '.' ||
    requested.includes('\0') ||
    path.isAbsolute(requested) ||
    path.win32.isAbsolute(requested) ||
    requested.includes('\\')
  )
    throw Error('INVALID_PATH')
  const parts = requested.split('/')
  if (parts.some((name) => !name || name === '.' || name === '..' || isSensitive(name)))
    throw Error('INVALID_PATH')
  const root = await fs.realpath(w.root)
  const parent = parts.slice(0, -1).join('/') || '.'
  const parentPath = await resolveSafe(w, parent)
  if (!(await fs.lstat(parentPath)).isDirectory()) throw Error('NOT_DIRECTORY')
  const target = path.join(parentPath, parts[parts.length - 1])
  await assertNotRuntimeData(target)
  if (target === root || !target.startsWith(root + path.sep)) throw Error('OUTSIDE_WORKSPACE')
  return target
}

/** 拒绝通过 ./ 或尾随分隔符把整个工作区根目录当成删除/移动目标。 */
export function assertMutationSource(requested: string) {
  if (!requested || requested.split('/').some((part) => !part || part === '.' || part === '..'))
    throw Error('INVALID_PATH')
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
