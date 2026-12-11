import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'

import { resolveContentPath, resolveExistingPath } from '../../../workspace/filesystem/path-safety'
import type { LocalWorkspace } from '../../../workspace/state'
import type { OperationApprovalContext } from '../../operation'

/** 用安全解析后的项目标识及元数据绑定审批的文件或目录，不读取正文。 */
export async function fileApprovalFingerprint(
  workspace: LocalWorkspace,
  requested: string,
  metadataOnly = false,
) {
  const resolvePath = metadataOnly ? resolveExistingPath : resolveContentPath
  const target = await resolvePath(workspace, requested)
  const stat = await fs.lstat(target, { bigint: true })
  return createHash('sha256')
    .update(
      [target, stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].join('\0'),
    )
    .digest('hex')
}

export async function filePathApproval(
  workspace: LocalWorkspace,
  requested: string,
  preview: string,
  metadataOnly = false,
): Promise<OperationApprovalContext> {
  return {
    path: requested,
    preview,
    fingerprint: await fileApprovalFingerprint(workspace, requested, metadataOnly),
    externalDetails: '路径：' + requested + '\n' + preview,
  }
}
