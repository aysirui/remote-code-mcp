import { DEFAULT_SETTINGS, type RuntimeSettings, ToolInputs } from '@rcm/protocol'

import { assertSafeRelativePath } from '../../../../workspace/filesystem/path-safety'
import type { LocalWorkspace } from '../../../../workspace/state'
import type { OperationHandler } from '../../../operation'
import { assertWorkspaceGitRoot, exec, gitArgs, gitEnv } from '../../core/executor'
import { gitDeadline, gitRemaining, withGitTimeout } from '../../core/timeout'

/** 返回当前分支和非敏感文件状态；过滤密钥目录及凭据文件名。 */
export async function gitStatus(
  workspace: LocalWorkspace,
  settings: RuntimeSettings = DEFAULT_SETTINGS,
  rpcDeadline?: number,
) {
  const deadline = gitDeadline(settings.gitReadTimeoutMs, rpcDeadline)
  const root = await assertWorkspaceGitRoot(workspace, deadline)
  const { stdout } = await withGitTimeout('status', () =>
    exec(
      'git',
      [
        ...gitArgs,
        'status',
        '--short',
        '--branch',
        '-z',
        '--no-renames',
        '--ignore-submodules=all',
      ],
      {
        cwd: root,
        env: gitEnv(),
        timeout: gitRemaining(deadline, 'status'),
        maxBuffer: settings.gitStatusLimitBytes,
      },
    ),
  )
  const entries = stdout
    .split('\0')
    .filter(Boolean)
    .filter((line) => {
      if (line.startsWith('## ')) return true
      try {
        assertSafeRelativePath(line.slice(3).replace(/\/$/, ''))
        return true
      } catch {
        return false
      }
    })
  return entries.length ? entries.join('\n') + '\n' : ''
}

export const gitStatusOperation = {
  async validate(workspace, raw, settings, deadline) {
    ToolInputs['git.status'].parse(raw)
    await assertWorkspaceGitRoot(workspace, gitDeadline(settings.gitReadTimeoutMs, deadline))
  },
  approval() {
    return { path: 'Git 工作区', preview: '读取 Git 工作区状态' }
  },
  async execute(workspace, raw, settings, { deadline }) {
    ToolInputs['git.status'].parse(raw)
    return gitStatus(workspace, settings, deadline)
  },
} satisfies OperationHandler
