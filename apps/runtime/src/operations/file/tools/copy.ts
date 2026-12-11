import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import fs from 'node:fs/promises'

import { type RuntimeSettings, ToolInputs } from '@rcm/protocol'

import { measureFile } from '../../../workspace/filesystem/io'
import { resolveContentPath } from '../../../workspace/filesystem/path-safety'
import type { LocalWorkspace } from '../../../workspace/state'
import type { OperationHandler } from '../../operation'
import { fileApprovalFingerprint } from '../approval/context'
import { safeDestination } from '../core/mutation-path'

/** 复制仅支持已授权普通文件，不覆盖目标。 */
async function copyPaths(w: LocalWorkspace, from: string, to: string, settings: RuntimeSettings) {
  const source = await resolveContentPath(w, from)
  const stat = await fs.lstat(source)
  if (!stat.isFile()) throw Error('NOT_REGULAR_FILE')
  if (stat.size > settings.fileBinaryLimitBytes) throw Error('FILE_TOO_LARGE')
  const target = await safeDestination(w, to)
  try {
    await fs.lstat(target)
    throw Error('DESTINATION_EXISTS')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  return { source, target, size: stat.size }
}

/** 审批绑定源文件身份、内容及目标位置；自动复制不预读源文件正文。 */
async function copySnapshot(
  w: LocalWorkspace,
  from: string,
  to: string,
  settings: RuntimeSettings,
) {
  const { target } = await copyPaths(w, from, to, settings)
  const identity = await fileApprovalFingerprint(w, from)
  const measured = await measureFile(w, from, settings.fileBinaryLimitBytes)
  if (identity !== (await fileApprovalFingerprint(w, from))) throw Error('FILE_CHANGED')
  return { ...measured, fingerprint: fingerprint(identity, measured, target) }
}

function fingerprint(identity: string, measured: { size: number; sha256: string }, target: string) {
  return createHash('sha256')
    .update(JSON.stringify([identity, measured, target]))
    .digest('hex')
}

/** 使用操作系统原生复制能力；只对已复制内容计算一次摘要，不自研复制循环或资源锁。 */
export const fileCopyOperation = {
  async validate(w, raw, settings) {
    const p = ToolInputs['file.copy'].parse(raw)
    await copyPaths(w, p.from, p.to, settings)
  },
  async approval(w, raw, settings) {
    const p = ToolInputs['file.copy'].parse(raw)
    const snapshot = await copySnapshot(w, p.from, p.to, settings)
    const preview = '复制普通文件，不覆盖目标'
    return {
      path: p.from + ' → ' + p.to,
      preview,
      bytes: snapshot.size,
      fingerprint: snapshot.fingerprint,
      externalDetails: '源路径：' + p.from + '\n目标路径：' + p.to + '\n' + preview,
    }
  },
  async execute(w, raw, settings, { expectedFingerprint, deadline, fileTransfer }) {
    const p = ToolInputs['file.copy'].parse(raw)
    const { source, target, size } = await copyPaths(w, p.from, p.to, settings)
    const identity = await fileApprovalFingerprint(w, p.from)
    // 经过审批才需要再次读取源摘要；自动复制只核验文件身份及最终结果。
    if (expectedFingerprint) {
      const measured = await measureFile(w, p.from, settings.fileBinaryLimitBytes)
      if (fingerprint(identity, measured, target) !== expectedFingerprint)
        throw Error('APPROVAL_RESOURCE_CHANGED')
    }
    const signal =
      fileTransfer?.signal ??
      (deadline ? AbortSignal.timeout(Math.max(1, deadline - Date.now())) : undefined)
    signal?.throwIfAborted()
    fileTransfer?.assertActive()
    try {
      await fs.copyFile(source, target, constants.COPYFILE_EXCL)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST')
        throw Error('DESTINATION_EXISTS', { cause: error })
      throw error
    }
    try {
      const measured = await measureFile(w, p.to, settings.fileBinaryLimitBytes)
      if (measured.size !== size || identity !== (await fileApprovalFingerprint(w, p.from)))
        throw Error('FILE_CHANGED')
      if (expectedFingerprint && fingerprint(identity, measured, target) !== expectedFingerprint)
        throw Error('APPROVAL_RESOURCE_CHANGED')
      signal?.throwIfAborted()
      fileTransfer?.assertActive()
      return { from: p.from, to: p.to, ...measured, copied: true as const }
    } catch (error) {
      // 排他创建成功后才清理本次失败的复制；不删除已存在的目标。
      await fs.rm(target, { force: true }).catch(() => {})
      throw error
    }
  },
} satisfies OperationHandler
