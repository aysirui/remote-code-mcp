import { DEFAULT_SETTINGS, type RuntimeSettings, ToolInputs } from '@rcm/protocol'

import type { LocalWorkspace } from '../../../../workspace/state'
import type { OperationHandler } from '../../../operation'
import { assertWorkspaceGitRoot, exec, gitArgs, gitEnv } from '../../core/executor'

/** 返回最近提交的精简元数据；不返回文件列表、补丁或仓库绝对路径。 */
export async function gitLog(
  workspace: LocalWorkspace,
  limit = 10,
  settings: RuntimeSettings = DEFAULT_SETTINGS,
) {
  if (!Number.isInteger(limit) || limit < 1 || limit > settings.gitLogMaxEntries)
    throw Error('INVALID_GIT_LOG_LIMIT')
  const root = await assertWorkspaceGitRoot(workspace)
  const { stdout } = await exec(
    'git',
    [
      ...gitArgs,
      '--no-pager',
      'log',
      '-n',
      String(limit),
      '--date=short',
      '--format=%h%x09%ad%x09%an%x09%s',
    ],
    {
      cwd: root,
      env: gitEnv(),
      timeout: settings.gitReadTimeoutMs,
      maxBuffer: Math.max(128 * 1024, settings.gitLogMaxEntries * 1024),
    },
  )
  return stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [hash, date, author, ...subject] = line.split('\t')
      return { hash, date, author, subject: subject.join('\t').slice(0, 300) }
    })
}

export const gitLogOperation = {
  async validate(workspace, raw) {
    ToolInputs['git.log'].parse(raw)
    await assertWorkspaceGitRoot(workspace)
  },
  approval(_workspace, raw) {
    const { limit } = ToolInputs['git.log'].parse(raw)
    const preview = '读取最近 ' + limit + ' 条提交记录'
    return { path: 'Git 提交历史', preview, externalDetails: preview }
  },
  execute(workspace, raw, settings) {
    return gitLog(workspace, ToolInputs['git.log'].parse(raw).limit, settings)
  },
} satisfies OperationHandler
