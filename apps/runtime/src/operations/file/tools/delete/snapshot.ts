import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'

import { DEFAULT_SETTINGS, type RuntimeSettings } from '@rcm/protocol'

import { assertNoSensitiveSegment } from '../../../../workspace/filesystem/access-policy'
import { assertNotRuntimeData } from '../../../../workspace/filesystem/path-safety'

/** 递归检查待删除树并生成稳定快照；快照用于审批前后校验资源未发生变化。 */
export async function inspectDeleteTarget(
  target: string,
  settings: RuntimeSettings = DEFAULT_SETTINGS,
) {
  const entries: Array<{
    path: string
    type: string
    dev: number
    ino: number
    size: number
    mtimeMs: number
    ctimeMs: number
    contentHash?: string
  }> = []
  let totalBytes = 0
  async function visit(current: string, relative: string) {
    await assertNotRuntimeData(current)
    if (entries.length >= settings.fileMutationMaxEntries) throw Error('TOO_MANY_ENTRIES')
    const st = await fs.lstat(current)
    if (st.isSymbolicLink()) throw Error('SYMLINK_DENIED')
    if (st.isFile() && st.nlink > 1) throw Error('HARD_DENY_HARDLINK')
    if (st.isDirectory()) {
      entries.push({
        path: relative,
        type: 'directory',
        dev: st.dev,
        ino: st.ino,
        size: st.size,
        mtimeMs: st.mtimeMs,
        ctimeMs: st.ctimeMs,
      })
      const children = (await fs.readdir(current)).sort()
      for (const child of children) {
        assertNoSensitiveSegment(path.join(current, child), [child])
        await visit(path.join(current, child), relative ? relative + '/' + child : child)
      }
      // 遍历期间目录被替换或增删条目时，不生成混合时刻的审批快照。
      const after = await fs.lstat(current)
      if (
        after.isSymbolicLink() ||
        after.dev !== st.dev ||
        after.ino !== st.ino ||
        after.mtimeMs !== st.mtimeMs ||
        after.ctimeMs !== st.ctimeMs ||
        JSON.stringify((await fs.readdir(current)).sort()) !== JSON.stringify(children)
      )
        throw Error('DELETE_TARGET_CHANGED_DURING_APPROVAL')
      return
    }
    if (!st.isFile()) throw Error('UNSUPPORTED_FILE_TYPE')
    // 内容参与快照，防止同长度改写并恢复 mtime 后复用旧审批；限制总读取量。
    totalBytes += st.size
    if (totalBytes > settings.fileDeleteSnapshotLimitBytes) throw Error('DELETE_SNAPSHOT_TOO_LARGE')
    const fd = await fs.open(current, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
    let contentHash: string
    try {
      const opened = await fd.stat()
      if (!opened.isFile() || opened.nlink > 1 || opened.dev !== st.dev || opened.ino !== st.ino)
        throw Error('DELETE_TARGET_CHANGED_DURING_APPROVAL')
      const hash = createHash('sha256')
      const buffer = Buffer.alloc(64 * 1024)
      let readBytes = 0
      for (;;) {
        const { bytesRead } = await fd.read(buffer, 0, buffer.length, null)
        if (!bytesRead) break
        readBytes += bytesRead
        if (readBytes > st.size) throw Error('DELETE_TARGET_CHANGED_DURING_APPROVAL')
        hash.update(buffer.subarray(0, bytesRead))
      }
      const after = await fd.stat()
      const named = await fs.lstat(current)
      if (
        readBytes !== st.size ||
        after.mtimeMs !== st.mtimeMs ||
        after.ctimeMs !== st.ctimeMs ||
        named.dev !== st.dev ||
        named.ino !== st.ino ||
        named.isSymbolicLink() ||
        named.nlink > 1 ||
        after.nlink > 1
      )
        throw Error('DELETE_TARGET_CHANGED_DURING_APPROVAL')
      contentHash = hash.digest('hex')
    } finally {
      await fd.close()
    }
    entries.push({
      path: relative,
      type: 'file',
      dev: st.dev,
      ino: st.ino,
      size: st.size,
      mtimeMs: st.mtimeMs,
      ctimeMs: st.ctimeMs,
      contentHash,
    })
  }
  await visit(target, '')
  const fingerprint = createHash('sha256')
    .update(JSON.stringify({ target: path.resolve(target), entries }))
    .digest('hex')
  // 文件本身计为 1 项；目录只统计其内部子项，避免把容器目录重复计入批量删除数量。
  const entryCount = entries.length - (entries[0]?.type === 'directory' ? 1 : 0)
  // 不从目标父目录推测工作区；根目录由调用方按授权工作区明确拒绝。
  return { entryCount, fingerprint, contentHash: entries[0]?.contentHash }
}

/** 递归删除安全上限：超过有效目录项上限时直接拒绝，与审批策略无关。 */
export const HIGH_RISK_DELETE_THRESHOLD = DEFAULT_SETTINGS.fileDeleteMaxEntries
