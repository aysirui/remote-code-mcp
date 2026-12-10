import type { MutationContext } from '../../core/mutation-plan'

export async function resolveIntegrationTarget(context: MutationContext, ref: string) {
  const hash = await context.session.ref(ref)
  context.state.target = hash
  const parents = (await context.session.run(['show', '-s', '--format=%P', hash], 4096))
    .trim()
    .split(' ')
    .filter(Boolean)
  return { hash, parents }
}
