import fs from 'node:fs/promises'

import { type RuntimeSettings, ToolInputs } from '@rcm/protocol'

import { isSensitive } from '../../../workspace/filesystem/access-policy'
import { resolveExistingPath } from '../../../workspace/filesystem/path-safety'
import type { LocalWorkspace } from '../../../workspace/state'
import type { OperationHandler } from '../../operation'
import { filePathApproval } from '../approval/context'

async function listWorkspace(w: LocalWorkspace, requested: string, settings: RuntimeSettings) {
  const filename = await resolveExistingPath(w, requested)
  const stat = await fs.lstat(filename)
  if (!stat.isDirectory()) throw Error('NOT_DIRECTORY')
  return (await fs.readdir(filename, { withFileTypes: true }))
    .filter((e) => !isSensitive(e.name) && !e.isSymbolicLink())
    .slice(0, settings.fileListMaxEntries)
    .map((e) => ({ name: e.name, type: e.isDirectory() ? 'directory' : 'file' }))
}

export const fileListOperation = {
  async validate(w, raw) {
    const { path } = ToolInputs['file.list'].parse(raw)
    await resolveExistingPath(w, path)
  },
  approval(w, raw) {
    const { path } = ToolInputs['file.list'].parse(raw)
    return filePathApproval(w, path, '读取目录清单', true)
  },
  execute(w, raw, settings) {
    return listWorkspace(w, ToolInputs['file.list'].parse(raw).path, settings)
  },
} satisfies OperationHandler
