import { ToolInputs } from '@rcm/protocol'

import { assertSafeRelativePath } from '../../../../workspace/filesystem/path-safety'
import type { MutationContext } from '../../core/mutation-plan'
import { exactPaths } from '../../core/pathspec'
import { definePlannedMutation } from '../../core/session-operation'

export async function planRestore(context: MutationContext, raw: unknown) {
  const { session, plan, snapshot } = context
  const { paths, target } = ToolInputs['git.restore'].parse(raw)
  if (new Set(paths).size !== paths.length) throw Error('INVALID_TOOL_ARGUMENTS')
  for (const file of paths) assertSafeRelativePath(file)
  if (paths.reduce((size, file) => size + file.length * 4 + 80, 0) > 12000)
    throw Error('GIT_TOO_MANY_FILES')
  await snapshot([], false, paths)
  return plan(
    paths.join(', '),
    (target === 'staged' ? '仅取消暂存，不改变工作树。' : '将覆盖指定文件的未暂存修改。') +
      '\n' +
      paths.join('\n'),
    async () => {
      await session.run([
        'restore',
        target === 'staged' ? '--staged' : '--worktree',
        '--',
        ...exactPaths(paths),
      ])
      return { restored: paths, target }
    },
  )
}

export const gitRestoreOperation = definePlannedMutation('git.restore', planRestore)
