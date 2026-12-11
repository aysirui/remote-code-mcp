import type { MutationContext } from '../../core/mutation-plan'
import { exactRef } from '../../core/references'
import type { GitSession } from '../../core/session'

/** 仅用于展示脱敏地址，不承担 Git 地址合法性校验。 */
export function displayRemoteAddress(value: string, localPreview = false) {
  try {
    const url = new URL(value)
    if (['https:', 'http:', 'ssh:', 'git:'].includes(url.protocol) && url.hostname)
      return url.protocol + '//' + url.host + (localPreview ? url.pathname : '/…')
  } catch {
    // SCP 风格没有 URL scheme，仅提取主机用于展示。
  }
  const scp = /^(?:[^@/:\\\s]+@)?(\[[^\]]+\]|[^/:\\\s]+):([^:][\s\S]*)$/.exec(value)
  if (scp && !value.includes('://') && !/^[a-z]:/i.test(value))
    return 'ssh://' + scp[1] + (localPreview ? '/' + scp[2] : '/…')
  return '本地或自定义远程（地址已隐藏）'
}

/** Git 原生解析实际远程地址，包括 pushurl、insteadOf 和 pushInsteadOf；不自行解析连接语法。 */
export async function remoteUrls(session: GitSession, remote: string, push = false) {
  const result = await session.run(
    ['remote', 'get-url', '--all', ...(push ? ['--push'] : []), remote],
    64 * 1024,
  )
  return result.trimEnd().split(/\r?\n/).filter(Boolean)
}

/** 审批绑定实际生效的单一目的地和目标引用；拒绝多目标推送，防止审批范围歧义。 */
export async function resolveRemoteTarget(
  context: MutationContext,
  remote: string,
  targetBranch: string,
  push = false,
) {
  const { session, state } = context
  const source = 'refs/heads/' + targetBranch
  const tracking = 'refs/remotes/' + remote + '/' + targetBranch
  await session.checkName(source)
  await session.checkName(tracking)
  const urls = await remoteUrls(session, remote, push)
  if (urls.length !== 1) throw Error('GIT_UNSUPPORTED_REMOTE')
  state.remote = urls[0]
  state.tracking = await session.exactRef(tracking)
  return {
    remote,
    branch: targetBranch,
    source,
    tracking,
    url: urls[0],
    display: displayRemoteAddress(urls[0], true),
  }
}

/** 执行前复核 Git 实际解析出的目的地，避免用户配置变化后使用未经批准的地址。 */
export async function assertRemoteTarget(
  session: GitSession,
  target: Awaited<ReturnType<typeof resolveRemoteTarget>>,
  push = false,
) {
  const urls = await remoteUrls(session, target.remote, push)
  if (urls.length !== 1 || urls[0] !== target.url) throw Error('GIT_STATE_CHANGED_DURING_APPROVAL')
}

/** 仅获取指定分支。用已配置远程名称，避免 URL 被二次重写。显式关闭额外引用更新。 */
export async function fetchBranch(
  session: GitSession,
  target: Awaited<ReturnType<typeof resolveRemoteTarget>>,
) {
  await assertRemoteTarget(session, target)
  await session.run(
    [
      'fetch',
      '--no-tags',
      '--no-prune',
      '--no-prune-tags',
      '--refmap=',
      '--no-recurse-submodules',
      '--no-write-fetch-head',
      '--no-auto-maintenance',
      target.remote,
      target.source + ':' + target.tracking,
    ],
    128 * 1024,
  )
  return exactRef(session, target.tracking)
}
