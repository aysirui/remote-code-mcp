import { createHash } from 'node:crypto'

import { DEFAULT_SETTINGS, type RuntimeSettings, ToolInputs } from '@rcm/protocol'

import { measureFile } from '../../../../workspace/filesystem/io'
import {
  assertSafeRelativePath,
  inspectWorkspacePath,
} from '../../../../workspace/filesystem/path-safety'
import type { LocalWorkspace } from '../../../../workspace/state'
import type { OperationHandler } from '../../../operation'
import { assertWorkspaceGitRoot, exec, gitArgs, gitEnv } from '../../core/executor'
import { gitDeadline, gitRemaining, withGitTimeout } from '../../core/timeout'

/** 暂存普通文件内容或已删除的跟踪文件；审批指纹区分内容变更与删除。 */
async function addSnapshot(
  workspace: LocalWorkspace,
  files: string[],
  settings: RuntimeSettings,
  deadline = gitDeadline(settings.gitAddTimeoutMs),
) {
  if (!Array.isArray(files) || files.length < 1 || files.length > settings.gitAddMaxFiles)
    throw Error('GIT_TOO_MANY_FILES')
  const root = await assertWorkspaceGitRoot(workspace, deadline)
  const seen = new Set<string>()
  let totalBytes = 0
  const entries: Array<
    { path: string; size: number; sha256: string } | { path: string; deleted: true; index: string }
  > = []
  for (const file of files) {
    gitRemaining(deadline, 'snapshot')
    assertSafeRelativePath(file)
    if (seen.has(file)) throw Error('DUPLICATE_GIT_ADD_PATH')
    seen.add(file)
    const { stat } = await inspectWorkspacePath(workspace, file)
    if (!stat) {
      // 工作树已明确缺失，只需查询索引是否仍跟踪该普通文件；不读取不存在的内容。
      const { stdout } = await withGitTimeout('ls-files', () =>
        exec('git', [...gitArgs, '--literal-pathspecs', 'ls-files', '--stage', '-z', '--', file], {
          cwd: root,
          env: gitEnv(),
          timeout: gitRemaining(deadline, 'ls-files'),
          maxBuffer: 64 * 1024,
        }),
      )
      const index = stdout.split('\0').filter(Boolean)
      const match =
        index.length === 1 &&
        /^(100644|100755) ([a-f0-9]{40}|[a-f0-9]{64}) 0\t([\s\S]+)$/.exec(index[0])
      if (!match || match[3] !== file) throw Error('FILE_NOT_FOUND')
      entries.push({ path: file, deleted: true, index: index[0] })
      continue
    }
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error('GIT_ADD_REGULAR_FILES_ONLY')
    if (stat.size > settings.gitAddFileLimitBytes) throw Error('GIT_ADD_FILE_TOO_LARGE')
    totalBytes += stat.size
    if (totalBytes > settings.gitAddTotalLimitBytes) throw Error('GIT_ADD_TOTAL_TOO_LARGE')
    const content = await measureFile(workspace, file, settings.gitAddFileLimitBytes)
    entries.push({
      path: file,
      ...content,
    })
  }
  entries.sort((a, b) => a.path.localeCompare(b.path))
  const fingerprint = createHash('sha256').update(JSON.stringify(entries)).digest('hex')
  return { root, entries, fingerprint }
}

export async function gitAddApproval(
  workspace: LocalWorkspace,
  files: string[],
  settings: RuntimeSettings = DEFAULT_SETTINGS,
) {
  const snapshot = await addSnapshot(workspace, files, settings)
  return {
    path: snapshot.entries.map((entry) => entry.path).join(', '),
    preview:
      `暂存以下文件变更（单文件最大 ${settings.gitAddFileLimitBytes} 字节，总计最大 ${settings.gitAddTotalLimitBytes} 字节）：\n` +
      snapshot.entries
        .map((entry) =>
          'deleted' in entry ? entry.path + '（删除）' : entry.path + ' (' + entry.size + ' bytes)',
        )
        .join('\n'),
    fingerprint: snapshot.fingerprint,
  }
}

/** 暂存指定普通文件的新增、修改和删除；不接受目录、通配符或调用方 pathspec magic。 */
export async function gitAdd(
  workspace: LocalWorkspace,
  files: string[],
  expectedFingerprint?: string,
  settings: RuntimeSettings = DEFAULT_SETTINGS,
  rpcDeadline?: number,
) {
  const deadline = gitDeadline(settings.gitAddTimeoutMs, rpcDeadline)
  const snapshot = await addSnapshot(workspace, files, settings, deadline)
  if (expectedFingerprint && snapshot.fingerprint !== expectedFingerprint)
    throw Error('GIT_STATE_CHANGED_DURING_APPROVAL')
  // 避免超过 Windows 原生命令行容量；超限时由调用方分批暂存。
  if (
    process.platform === 'win32' &&
    files.reduce((total, file) => total + file.length * 2 + 4, 0) > 30_000
  )
    throw Error('GIT_TOO_MANY_FILES')
  const { stdout, stderr } = await withGitTimeout('add', () =>
    exec(
      'git',
      [
        ...gitArgs,
        '--literal-pathspecs',
        'add',
        '--',
        ...snapshot.entries.map((entry) => entry.path),
      ],
      {
        cwd: snapshot.root,
        env: gitEnv(),
        timeout: gitRemaining(deadline, 'add'),
        maxBuffer: 64 * 1024,
      },
    ),
  )
  return {
    staged: snapshot.entries.map((entry) => entry.path),
    output: (stdout + stderr).slice(0, 2000),
  }
}

export const gitAddOperation = {
  async validate(_workspace, raw) {
    // 审批预览和执行分别生成完整暂存快照，不在参数前检重复读取文件。
    for (const file of ToolInputs['git.add'].parse(raw).paths) assertSafeRelativePath(file)
  },
  async approval(workspace, raw, settings) {
    const { paths } = ToolInputs['git.add'].parse(raw)
    const result = await gitAddApproval(workspace, paths, settings)
    return {
      ...result,
      externalDetails: result.preview,
      ...(paths.length === 1 && /^[A-Za-z0-9_./-]{1,45}$/.test(paths[0])
        ? { quickApprovalText: 'git add -- ' + paths[0] }
        : {}),
    }
  },
  execute(workspace, raw, settings, { expectedFingerprint, deadline }) {
    return gitAdd(
      workspace,
      ToolInputs['git.add'].parse(raw).paths,
      expectedFingerprint,
      settings,
      deadline,
    )
  },
} satisfies OperationHandler
