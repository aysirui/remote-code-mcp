import type { Operation } from '@rcm/protocol'

import type { OperationHandler } from '../operation'

import { commandListOperation } from './tools/list'
import { commandRunOperation } from './tools/run'

export const commandHandlers = {
  'command.list': commandListOperation,
  'command.run': commandRunOperation,
} satisfies Record<Extract<Operation, `command.${string}`>, OperationHandler>
