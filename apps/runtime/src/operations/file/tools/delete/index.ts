import fs from 'node:fs/promises'

import { DEFAULT_SETTINGS, type RuntimeSettings, ToolInputs } from '@rcm/protocol'

import {
  assertSafeRelativePath,
  resolveContentPath,
} from '../../../../workspace/filesystem/path-safety'
import type { LocalWorkspace } from '../../../../workspace/state'
import type { OperationHandler } from '../../../operation'
import { verifyTree } from '../../core/mutation-path'

import { HIGH_RISK_DELETE_THRESHOLD, inspectDeleteTarget } from './snapshot'

/**
 * 删除文件必须提供内容 SHA-256；删除目录默认仅允许空目录。
 * 递归删除超过有效配置的目录项上限时直接拒绝。
 */
export async function deleteChecked(
  w: LocalWorkspace,
  requested: string,
  recursive: boolean,
  expectedSha256?: string,
  expectedResourceHash?: string,
  settings: RuntimeSettings = DEFAULT_SETTINGS,
) {
  // 删除不允许使用工作区根目录，统一使用公共路径语法规则。
  assertSafeRelativePath(requested)
  const target = await resolveContentPath(w, requested, 'mutation')
  if (target === (await fs.realpath(w.root))) throw Error('WORKSPACE_ROOT_PROTECTED')
  const snapshot = await inspectDeleteTarget(target, settings)
  if (
    recursive &&
    snapshot.entryCount > Math.min(HIGH_RISK_DELETE_THRESHOLD, settings.fileDeleteMaxEntries)
  )
    throw Error('HIGH_RISK_DELETE_DENIED')
  if (expectedResourceHash && snapshot.fingerprint !== expectedResourceHash)
    throw Error('DELETE_TARGET_CHANGED_DURING_APPROVAL')
  const st = await fs.lstat(target)
  if (st.isSymbolicLink()) throw Error('SYMLINK_DENIED')
  if (st.isFile()) {
    if (!expectedSha256) throw Error('EXPECTED_SHA256_REQUIRED')
    // 删除比较原始字节的 SHA-256；复用快照的流式校验，支持 PNG 等二进制文件。
    if (snapshot.contentHash !== expectedSha256) throw Error('FILE_CONFLICT')
    const latest = await inspectDeleteTarget(target, settings)
    if (latest.fingerprint !== snapshot.fingerprint)
      throw Error('DELETE_TARGET_CHANGED_DURING_APPROVAL')
    await fs.unlink(target)
  } else if (st.isDirectory()) {
    if (expectedSha256) throw Error('INVALID_FILE_HASH')
    if (recursive) {
      await verifyTree(target, settings.fileMutationMaxEntries, 'delete')
      await resolveContentPath(w, requested, 'mutation')
      const latest = await inspectDeleteTarget(target, settings)
      if (latest.fingerprint !== snapshot.fingerprint)
        throw Error('DELETE_TARGET_CHANGED_DURING_APPROVAL')
      await fs.rm(target, { recursive: true, force: false })
    } else await fs.rmdir(target)
  } else throw Error('UNSUPPORTED_FILE_TYPE')
  return { path: requested, deleted: true }
}

export const fileDeleteOperation = {
  async validate(w, raw, settings) {
    const p = ToolInputs['file.delete'].parse(raw)
    assertSafeRelativePath(p.path)
    const target = await resolveContentPath(w, p.path, 'mutation')
    if (
      p.recursive &&
      (await inspectDeleteTarget(target, settings)).entryCount >
        Math.min(HIGH_RISK_DELETE_THRESHOLD, settings.fileDeleteMaxEntries)
    )
      throw Error('HIGH_RISK_DELETE_DENIED')
  },
  async approval(w, raw, settings) {
    const p = ToolInputs['file.delete'].parse(raw)
    assertSafeRelativePath(p.path)
    const snapshot = await inspectDeleteTarget(
      await resolveContentPath(w, p.path, 'mutation'),
      settings,
    )
    const itemCount = snapshot.entryCount
    const preview = p.recursive
      ? '递归删除目录（影响 ' + itemCount + ' 个目录项，不可撤销）'
      : '删除文件或空目录（不可撤销）'
    return {
      path: p.path,
      preview,
      itemCount,
      fingerprint: snapshot.fingerprint,
      externalDetails: '路径：' + p.path + '\n' + preview + '\n影响项数：' + itemCount,
    }
  },
  execute(w, raw, settings, { expectedFingerprint }) {
    const p = ToolInputs['file.delete'].parse(raw)
    return deleteChecked(w, p.path, p.recursive, p.expectedSha256, expectedFingerprint, settings)
  },
} satisfies OperationHandler
