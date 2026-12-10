import { createHash } from 'node:crypto'

import {
  DEFAULT_SETTINGS,
  GitCommitReceiptSchema,
  type RuntimeSettings,
  ToolInputs,
} from '@rcm/protocol'

import { assertSafeRelativePath, isSensitive } from '../../../../workspace/path-safety'
import type { LocalWorkspace } from '../../../../workspace/state'
import type { OperationHandler } from '../../../operation'
import {
  assertNoGitFilters,
  assertWorkspaceGitRoot,
  exec,
  gitArgs,
  gitEnv,
} from '../../core/executor'

/** 读取暂存区文件清单并执行数量、路径和敏感文件 Hard Deny。 */
async function stagedPaths(root: string, settings: RuntimeSettings): Promise<string[]> {
  const { stdout } = await exec('git', [...gitArgs, 'diff', '--cached', '--name-only', '-z'], {
    cwd: root,
    env: gitEnv(),
    timeout: 5000,
    maxBuffer: Math.max(128 * 1024, settings.gitCommitMaxFiles * 512),
  })
  const files = stdout.split('\0').filter(Boolean)
  if (!files.length) throw Error('GIT_NOTHING_STAGED')
  if (files.length > settings.gitCommitMaxFiles || files.some((file) => file.length > 500))
    throw Error('GIT_TOO_MANY_STAGED_FILES')
  for (const file of files) {
    assertSafeRelativePath(file)
    if (file.split('/').some(isSensitive)) throw Error('HARD_DENY_SENSITIVE_GIT_PATH')
  }
  return files
}

/** 对当前暂存区计算 Tree 与文件清单指纹，防止审批等待期间替换提交内容。 */
async function commitSnapshot(workspace: LocalWorkspace, settings: RuntimeSettings) {
  const root = await assertWorkspaceGitRoot(workspace)
  await assertNoGitFilters(root)
  const files = await stagedPaths(root, settings)
  const { stdout: tree } = await exec('git', [...gitArgs, 'write-tree'], {
    cwd: root,
    env: gitEnv(),
    timeout: 5000,
    maxBuffer: 16 * 1024,
  })
  const fingerprint = createHash('sha256')
    .update(tree.trim() + '\0' + files.join('\0'))
    .digest('hex')
  return { root, files, tree: tree.trim(), fingerprint }
}

export async function gitCommitApproval(
  workspace: LocalWorkspace,
  message: string,
  settings: RuntimeSettings = DEFAULT_SETTINGS,
) {
  const snapshot = await commitSnapshot(workspace, settings)
  return {
    path: snapshot.files.join(', '),
    preview: '提交当前已暂存文件：\n' + snapshot.files.join('\n') + '\n\n提交说明：\n' + message,
    fingerprint: snapshot.fingerprint,
  }
}

/** 仅提交当前暂存区；禁用 hooks 和签名，不支持 amend、空提交或任意 Git 参数。 */
export async function gitCommit(
  workspace: LocalWorkspace,
  message: string,
  expectedFingerprint?: string,
  settings: RuntimeSettings = DEFAULT_SETTINGS,
  notifyResult = false,
) {
  if (typeof message !== 'string' || !message.trim() || message.length > 500)
    throw Error('INVALID_GIT_COMMIT_MESSAGE')
  const snapshot = await commitSnapshot(workspace, settings)
  if (expectedFingerprint && snapshot.fingerprint !== expectedFingerprint)
    throw Error('GIT_STATE_CHANGED_DURING_APPROVAL')
  const result = await exec(
    'git',
    [...gitArgs, 'commit', '--no-verify', '--no-gpg-sign', '-m', message.trim()],
    {
      cwd: snapshot.root,
      env: gitEnv(),
      timeout: settings.gitCommitTimeoutMs,
      maxBuffer: 128 * 1024,
    },
  )
  const output = typeof result === 'string' ? result : result.stdout
  // Git 的固定英文提交回执包含操作实际写入的引用及短对象 ID。用该 ID 查询完整对象，
  // 避免提交结束后读取可能已被另一个本地操作移动的 HEAD。
  const summary = notifyResult && /^\[([^\s\]]+)(?: \(root-commit\))? ([a-f0-9]+)\]/.exec(output)
  const gitCommitReceipt = summary
    ? await exec('git', [...gitArgs, 'rev-parse', '--verify', summary[2] + '^{commit}'], {
        cwd: snapshot.root,
        env: gitEnv(),
        timeout: 5000,
        maxBuffer: 1024,
      }).then(
        ({ stdout }) =>
          GitCommitReceiptSchema.safeParse({ branch: summary[1], hash: stdout.trim() }).data,
        () => undefined,
      )
    : undefined
  // 读取通知附加信息失败时，已经成功的提交仍返回成功。
  return {
    committed: snapshot.files,
    tree: snapshot.tree,
    output: output.slice(0, 4000),
    gitCommitReceipt,
  }
}

export const gitCommitOperation = {
  async validate(workspace, raw, settings) {
    await gitCommitApproval(workspace, ToolInputs['git.commit'].parse(raw).message, settings)
  },
  async approval(workspace, raw, settings) {
    const { message } = ToolInputs['git.commit'].parse(raw)
    const result = await gitCommitApproval(workspace, message, settings)
    return { ...result, externalDetails: '暂存文件：' + result.path + '\n提交说明仅本机可见。' }
  },
  async execute(
    workspace,
    raw,
    settings,
    { expectedFingerprint, notifyResult, onGitCommitReceipt },
  ) {
    const result = await gitCommit(
      workspace,
      ToolInputs['git.commit'].parse(raw).message,
      expectedFingerprint,
      settings,
      notifyResult,
    )
    if (result.gitCommitReceipt) onGitCommitReceipt?.(result.gitCommitReceipt)
    return result
  },
} satisfies OperationHandler
