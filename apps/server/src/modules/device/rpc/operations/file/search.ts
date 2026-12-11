import { PARTIAL_RESULT_CODE, ToolOutputs } from '@rcm/protocol'

import type { RpcOperationHandler } from '../context'

export const fileSearchHandler: RpcOperationHandler = {
  result(context, result) {
    const parsed = (
      context.operation === 'file.find' ? ToolOutputs['file.find'] : ToolOutputs['file.search']
    ).safeParse(result)
    if (parsed.success && !parsed.data.complete) context.errorCode = PARTIAL_RESULT_CODE
    return result
  },
}
