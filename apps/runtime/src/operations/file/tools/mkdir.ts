import fs from 'node:fs/promises'

import { ToolInputs } from '@rcm/protocol'

import {
  assertSafeRelativePath,
  inspectWorkspacePath,
} from '../../../workspace/filesystem/path-safety'
import type { LocalWorkspace } from '../../../workspace/state'
import type { OperationHandler } from '../../operation'

/** 创建目录；每级路径均校验，禁止从工作区跳转至绝对路径、链接或敏感目录。 */
export async function mkdirChecked(w: LocalWorkspace, requested: string, recursive: boolean) {
  assertSafeRelativePath(requested, false, 'create-directory')
  if (!recursive) {
    const item = await inspectWorkspacePath(w, requested, 'create-directory')
    if (!item.parentExists) throw item.missingError ?? Error('FILE_NOT_FOUND')
    const target = item.path
    await fs.mkdir(target)
    return { path: requested, created: true }
  }
  const parts = requested.split('/')
  let relative = ''
  let created = false
  for (const part of parts) {
    relative = relative ? relative + '/' + part : part
    const item = await inspectWorkspacePath(w, relative, 'create-directory')
    if (item.stat) {
      if (!item.stat.isDirectory()) throw Error('NOT_DIRECTORY')
    } else {
      await fs.mkdir(item.path)
      created = true
    }
  }
  return { path: requested, created }
}

export const fileMkdirOperation = {
  async validate(w, raw) {
    const p = ToolInputs['file.mkdir'].parse(raw)
    assertSafeRelativePath(p.path, false, 'create-directory')
    const item = await inspectWorkspacePath(w, p.path, 'create-directory')
    if (!p.recursive && !item.parentExists) throw item.missingError ?? Error('FILE_NOT_FOUND')
    if (item.stat && !item.stat.isDirectory()) throw Error('NOT_DIRECTORY')
  },
  approval(_w, raw) {
    const p = ToolInputs['file.mkdir'].parse(raw)
    const preview = '创建目录' + (p.recursive ? '（含父目录）' : '')
    return { path: p.path, preview, externalDetails: '路径：' + p.path + '\n' + preview }
  },
  execute(w, raw) {
    const p = ToolInputs['file.mkdir'].parse(raw)
    return mkdirChecked(w, p.path, p.recursive)
  },
} satisfies OperationHandler
