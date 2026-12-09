import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'

import { type RpcRequest, ToolInputs } from '@rcm/protocol'

import { commandFingerprint } from '../operations/command/command-policy'
import { resolveCommandRequest } from '../operations/command/command-registry'
import { inspectDeleteTarget } from '../operations/file/file-operations'
import { gitApprovalContext } from '../operations/git/git-operations'
import { resolveSafe } from '../workspace/path-safety'
import type { LocalWorkspace } from '../workspace/state'

/** 用安全解析后的项目标识及元数据绑定审批的文件或目录，不读取正文。 */
export async function fileApprovalFingerprint(
  workspace: LocalWorkspace,
  requested: string,
  metadataOnly = false,
) {
  const target = await resolveSafe(
    workspace,
    requested,
    false,
    metadataOnly ? 'metadata' : 'content',
  )
  const stat = await fs.lstat(target, { bigint: true })
  return createHash('sha256')
    .update(
      [target, stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].join('\0'),
    )
    .digest('hex')
}

/** 审批确认后重新计算资源指纹，确保实际执行对象与用户看到的一致。 */
export async function verifyApprovalResource(
  workspace: LocalWorkspace,
  req: RpcRequest,
  approvalResourceHash: string | undefined,
) {
  if (approvalResourceHash === undefined) return
  let currentHash: string
  if (req.operation === 'file.delete') {
    const payload = req.payload as { path: string }
    currentHash = (
      await inspectDeleteTarget(await resolveSafe(workspace, payload.path), req.settings)
    ).fingerprint
  } else if (req.operation === 'command.run') {
    currentHash = commandFingerprint(resolveCommandRequest(workspace, req.payload).command)
  } else if (req.operation === 'file.move') {
    currentHash = await fileApprovalFingerprint(
      workspace,
      ToolInputs['file.move'].parse(req.payload).from,
    )
  } else if (
    req.operation === 'file.read' ||
    req.operation === 'file.stat' ||
    req.operation === 'file.list' ||
    req.operation === 'file.search'
  ) {
    const { path } = ToolInputs[req.operation].parse(req.payload)
    currentHash = await fileApprovalFingerprint(workspace, path, req.operation === 'file.stat')
  } else {
    currentHash = (await gitApprovalContext(workspace, req.operation, req.payload, req.settings))
      .fingerprint
  }
  if (currentHash !== approvalResourceHash) throw Error('APPROVAL_RESOURCE_CHANGED')
}
