import type { MutationContext } from '../../core/mutation-plan'
import { objectId } from '../../core/session'

/** 储藏序号必须绑定实际对象，审批后重新解析。 */
export async function resolveStash(context: MutationContext, index: number) {
  const { session, state } = context
  const ref = 'stash@{' + index + '}'
  const hash = await session.ref(ref)
  state.stash = await session.exactRef('refs/stash')
  state.stashTarget = hash
  return { ref, hash }
}

export async function validateStashApply(context: MutationContext, hash: string) {
  const parents = (await context.session.run(['show', '-s', '--format=%P', hash], 1024))
    .trim()
    .split(' ')
  // 外部创建的含未跟踪文件储藏不开放应用，避免未验证路径被恢复。
  if (parents.length !== 2 || parents.some((parent) => !objectId.test(parent)))
    throw Error('GIT_UNSAFE_TREE')
  await context.snapshot([hash, ...parents])
}
