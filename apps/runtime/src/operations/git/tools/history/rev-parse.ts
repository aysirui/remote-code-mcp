import { ToolInputs } from '@rcm/protocol'

import type { GitSession } from '../../core/session'
import { defineSessionQuery } from '../../core/session-operation'

export async function gitRevParse(session: GitSession, raw: unknown) {
  const { ref } = ToolInputs['git.rev_parse'].parse(raw)
  return { ref, hash: await session.ref(ref) }
}

export const gitRevParseOperation = defineSessionQuery('git.rev_parse', gitRevParse)
