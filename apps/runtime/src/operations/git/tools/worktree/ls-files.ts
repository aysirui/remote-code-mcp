import { ToolInputs } from '@rcm/protocol'

import {
  assertSafeRelativePath,
  inspectWorkspacePath,
} from '../../../../workspace/filesystem/path-safety'
import { safePath } from '../../core/pathspec'
import { bounded } from '../../core/result'
import type { GitSession } from '../../core/session'
import { splitNul } from '../../core/session'
import { defineSessionQuery } from '../../core/session-operation'

export async function gitLsFiles(session: GitSession, raw: unknown) {
  const settings = session.settings
  const bytes = settings.gitStatusLimitBytes
  const limit = (n: number) => Math.min(n, settings.fileListMaxEntries)
  const input = ToolInputs['git.ls_files'].parse(raw)
  assertSafeRelativePath(input.path, true)
  for (const pattern of input.patterns ?? []) {
    if (
      pattern.startsWith('/') ||
      pattern.split('/').some((part) => !part || part === '..' || part === '.')
    )
      throw Error('HARD_DENY_INVALID_PATH')
  }
  const mode = {
    tracked: ['--cached'],
    untracked: ['--others', '--exclude-standard'],
    modified: ['--modified'],
    deleted: ['--deleted'],
  }[input.mode]
  const candidates = [
    ...new Set(
      splitNul(
        await session.run([
          'ls-files',
          '-z',
          ...mode,
          '--',
          ...(input.patterns?.length ? input.patterns : ['.']),
        ]),
      ),
    ),
  ]
  const files: string[] = []
  let skipped = 0
  for (const file of candidates) {
    session.remaining('ls-files')
    if (input.path !== '.' && file !== input.path && !file.startsWith(input.path + '/')) continue
    if (!safePath(file)) {
      skipped++
      continue
    }
    try {
      // 列表只读取 Git 元数据，缺失文件不影响索引记录的展示。
      await inspectWorkspacePath(session.workspace, file)
      files.push(file)
    } catch (error) {
      if ((error as Error).message === 'HARD_DENY_WORKSPACE_ROOT_CHANGED') throw error
      skipped++
    }
  }
  const { items, ...state } = bounded(files, limit(input.limit), bytes, skipped)
  return { files: items, fileCount: items.length, ...state }
}

export const gitLsFilesOperation = defineSessionQuery('git.ls_files', gitLsFiles)
