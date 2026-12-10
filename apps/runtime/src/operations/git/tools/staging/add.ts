import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'

import { DEFAULT_SETTINGS, type RuntimeSettings, ToolInputs } from '@rcm/protocol'

import { measureFile } from '../../../../workspace/io'
import { assertSafeRelativePath, resolveSafe } from '../../../../workspace/path-safety'
import type { LocalWorkspace } from '../../../../workspace/state'
import type { OperationHandler } from '../../../operation'
import {
  assertNoGitFilters,
  assertWorkspaceGitRoot,
  exec,
  gitArgs,
  gitEnv,
} from '../../core/executor'

/** 暂存前读取普通文件内容并计算 SHA-256，作为审批期间的资源指纹。 */
async function addSnapshot(workspace: LocalWorkspace, files: string[], settings: RuntimeSettings) {
  if (!Array.isArray(files) || files.length < 1 || files.length > settings.gitAddMaxFiles)
    throw Error('GIT_TOO_MANY_FILES')
  const root = await assertWorkspaceGitRoot(workspace)
  await assertNoGitFilters(root)
  const seen = new Set<string>()
  let totalBytes = 0
  const entries: Array<{ path: string; size: number; sha256: string }> = []
  for (const file of files) {
    assertSafeRelativePath(file)
    if (seen.has(file)) throw Error('DUPLICATE_GIT_ADD_PATH')
    seen.add(file)
    const absolute = await resolveSafe(workspace, file)
    const stat = await fs.lstat(absolute)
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
      `暂存以下普通文件（单文件最大 ${settings.gitAddFileLimitBytes} 字节，总计最大 ${settings.gitAddTotalLimitBytes} 字节）：\n` +
      snapshot.entries.map((entry) => entry.path + ' (' + entry.size + ' bytes)').join('\n'),
    fingerprint: snapshot.fingerprint,
  }
}

/** 将指定的普通文件加入暂存区；不接受目录、路径通配符或 Git pathspec magic。 */
export async function gitAdd(
  workspace: LocalWorkspace,
  files: string[],
  expectedFingerprint?: string,
  settings: RuntimeSettings = DEFAULT_SETTINGS,
) {
  const snapshot = await addSnapshot(workspace, files, settings)
  if (expectedFingerprint && snapshot.fingerprint !== expectedFingerprint)
    throw Error('GIT_STATE_CHANGED_DURING_APPROVAL')
  // Windows 的命令行容量是平台硬限制，长路径时须分次暂存，避免仅按文件数判断。
  if (
    process.platform === 'win32' &&
    files.reduce((total, file) => total + file.length * 2 + 4, 0) > 30_000
  )
    throw Error('GIT_TOO_MANY_FILES')
  const { stdout, stderr } = await exec(
    'git',
    [...gitArgs, 'add', '--', ...snapshot.entries.map((entry) => entry.path)],
    {
      cwd: snapshot.root,
      env: gitEnv(),
      timeout: settings.gitAddTimeoutMs,
      maxBuffer: 64 * 1024,
    },
  )
  return {
    staged: snapshot.entries.map((entry) => entry.path),
    output: (stdout + stderr).slice(0, 2000),
  }
}

export const gitAddOperation = {
  async validate(workspace, raw, settings) {
    await gitAddApproval(workspace, ToolInputs['git.add'].parse(raw).paths, settings)
  },
  async approval(workspace, raw, settings) {
    const { paths } = ToolInputs['git.add'].parse(raw)
    const result = await gitAddApproval(workspace, paths, settings)
    return {
      ...result,
      externalDetails: '路径：' + paths.join('、'),
      ...(paths.length === 1 && /^[A-Za-z0-9_./-]{1,45}$/.test(paths[0])
        ? { quickApprovalText: 'git add -- ' + paths[0] }
        : {}),
    }
  },
  execute(workspace, raw, settings, { expectedFingerprint }) {
    return gitAdd(workspace, ToolInputs['git.add'].parse(raw).paths, expectedFingerprint, settings)
  },
} satisfies OperationHandler
