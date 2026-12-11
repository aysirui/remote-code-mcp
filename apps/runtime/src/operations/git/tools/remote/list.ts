import { ToolInputs } from '@rcm/protocol'

import { bounded } from '../../core/result'
import type { GitSession } from '../../core/session'
import { defineSessionQuery } from '../../core/session-operation'

import { displayRemoteAddress, remoteUrls } from './target'

export async function gitRemoteList(session: GitSession, raw: unknown) {
  const settings = session.settings
  const bytes = settings.gitStatusLimitBytes
  ToolInputs['git.remote_list'].parse(raw)
  const names = (await session.run(['remote'])).split('\n').filter(Boolean)
  const remotes = []
  for (const name of names.slice(0, settings.fileListMaxEntries)) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) continue
    const urls = await remoteUrls(session, name)
    // 只公开协议及主机；实际地址由 Git 解析。
    const url = displayRemoteAddress(urls[0] ?? '')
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
