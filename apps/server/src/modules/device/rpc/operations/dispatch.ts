import { isGitOperation, type Operation } from '@rcm/protocol'

import { commandRunHandler } from './command/run'
import type { RpcOperationHandler } from './context'
import { fileSearchHandler } from './file/search'
import { fileWriteHandler } from './file/write'
import { gitResultHandler } from './git/result'

const handlers: Partial<Record<Operation, RpcOperationHandler>> = {
  'command.run': commandRunHandler,
  'file.search': fileSearchHandler,
  'file.find': fileSearchHandler,
  'file.write': fileWriteHandler,
}
const defaultHandler: RpcOperationHandler = {}
export function rpcOperationHandler(operation: Operation) {
  return isGitOperation(operation) ? gitResultHandler : (handlers[operation] ?? defaultHandler)
}
