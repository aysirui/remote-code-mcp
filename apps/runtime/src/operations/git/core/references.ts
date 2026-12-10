import type { GitSession } from './session'

export async function assertAncestor(session: GitSession, from: string, to: string) {
  // merge-base --is-ancestor 的退出状态无 stdout；使用实际合并基准进行比较。
  const result = (await session.run(['merge-base', from, to], 1024, true)).trim()
  if (result !== from) throw Error('GIT_NON_FAST_FORWARD')
}

export async function exactRef(session: GitSession, ref: string) {
  await session.checkName(ref)
  const hash = await session.exactRef(ref)
  if (!hash) throw Error('GIT_REF_NOT_FOUND')
  return hash
}
