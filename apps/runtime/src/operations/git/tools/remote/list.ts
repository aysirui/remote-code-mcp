import { ToolInputs } from '@rcm/protocol'

import { bounded } from '../../core/result'
import type { GitSession } from '../../core/session'
import { splitNul } from '../../core/session'
import { defineSessionQuery } from '../../core/session-operation'

export async function gitRemoteList(session: GitSession, raw: unknown) {
  const settings = session.settings
  const bytes = settings.gitStatusLimitBytes
  ToolInputs['git.remote_list'].parse(raw)
  const names = (await session.run(['remote'])).split('\n').filter(Boolean)
  const remotes = []
  for (const name of names.slice(0, settings.fileListMaxEntries)) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) continue
    const urls = splitNul(
      await session.run(
        ['config', '--null', '--get-all', 'remote.' + name + '.url'],
        64 * 1024,
        true,
      ),
    )
    // 仅公开协议及主机，不泄露用户名、访问令牌、仓库路径或查询参数。
    let url = '本地或自定义远程（地址已隐藏）'
    try {
      const parsed = new URL(urls[0])
      if (['https:', 'http:', 'ssh:', 'git:'].includes(parsed.protocol) && parsed.hostname)
        url = parsed.protocol + '//' + parsed.host + '/…'
    } catch {
      /* SCP、文件路径和自定义 helper 地址不回传 */
    }
    remotes.push({ name, url })
  }
  const { items, ...state } = bounded(
    remotes,
    settings.fileListMaxEntries,
    bytes,
    names.length - remotes.length,
  )
  return { remotes: items, ...state }
}

export const gitRemoteListOperation = defineSessionQuery('git.remote_list', gitRemoteList)
