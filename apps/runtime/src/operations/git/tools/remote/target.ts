import type { MutationContext } from '../../core/mutation-plan'
import { exactRef } from '../../core/references'
import { type GitSession, splitNul } from '../../core/session'

async function remoteUrl(session: GitSession, remote: string, push = false) {
  const urls = splitNul(
    await session.run(
      ['config', '--null', '--get-all', 'remote.' + remote + '.url'],
      64 * 1024,
      true,
    ),
  )
  const pushUrls = push
    ? splitNul(
        await session.run(
          ['config', '--null', '--get-all', 'remote.' + remote + '.pushurl'],
          64 * 1024,
          true,
        ),
      )
    : []
  const values = pushUrls.length ? pushUrls : urls
  if (values.length !== 1) throw Error('GIT_UNSUPPORTED_REMOTE')
  let url: URL
  try {
    url = new URL(values[0])
  } catch {
    throw Error('GIT_UNSUPPORTED_REMOTE')
  }
  if (
    url.protocol !== 'https:' ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    /[\r\n\0]/.test(values[0])
  )
    throw Error('GIT_UNSUPPORTED_REMOTE')
  return { value: values[0], display: url.origin + '/…' }
}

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
  const url = await remoteUrl(session, remote, push)
  state.remote = url.value
  state.tracking = await session.exactRef(tracking)
  return { remote, branch: targetBranch, source, tracking, url: url.value }
}

export async function fetchBranch(
  session: GitSession,
  target: Awaited<ReturnType<typeof resolveRemoteTarget>>,
) {
  await session.run(
    [
      'fetch',
      '--no-tags',
      '--no-recurse-submodules',
      '--no-write-fetch-head',
      '--no-auto-maintenance',
      target.url,
      target.source + ':' + target.tracking,
    ],
    128 * 1024,
  )
  return exactRef(session, target.tracking)
}
