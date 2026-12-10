import fs from 'node:fs/promises'
import path from 'node:path'

import { ToolInputs } from '@rcm/protocol'

import { assertSafeRelativePath, isSensitive, resolveSafe } from '../../../workspace/path-safety'
import type { LocalWorkspace } from '../../../workspace/state'
import type { OperationHandler } from '../../operation'
import { safeDestination } from '../core/mutation-path'

/** 创建目录；每级路径均校验，禁止从工作区跳转至绝对路径、链接或敏感目录。 */
export async function mkdirChecked(w: LocalWorkspace, requested: string, recursive: boolean) {
  assertSafeRelativePath(requested)
  if (!recursive) {
    const target = await safeDestination(w, requested)
    await fs.mkdir(target)
    return { path: requested, created: true }
  }
  const parts = requested.split('/')
  if (
    !parts.length ||
    parts.some((x) => !x || x === '.' || x === '..' || isSensitive(x)) ||
    path.isAbsolute(requested) ||
    path.win32.isAbsolute(requested) ||
    requested.includes('\\')
  )
    throw Error('INVALID_PATH')
  let relative = ''
  let created = false
  for (const part of parts) {
    relative = relative ? relative + '/' + part : part
    const target = await safeDestination(w, relative)
    try {
      const st = await fs.lstat(target)
      if (st.isSymbolicLink() || !st.isDirectory()) throw Error('NOT_DIRECTORY')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
      await fs.mkdir(target)
      created = true
    }
  }
  return { path: requested, created }
}

export const fileMkdirOperation = {
  async validate(w, raw) {
    const p = ToolInputs['file.mkdir'].parse(raw)
    assertSafeRelativePath(p.path)
    const parts = p.path.split('/')
    if (!p.recursive) {
      await resolveSafe(w, parts.slice(0, -1).join('/') || '.')
      return
    }
    // 递归创建只允许从最近一个真实存在且已验证的父目录向下创建。
    for (let length = parts.length - 1; length >= 0; length--) {
      const parent = parts.slice(0, length).join('/') || '.'
      try {
        await resolveSafe(w, parent)
        return
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
    throw Error('HARD_DENY_INVALID_PARENT')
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
