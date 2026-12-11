import type { Operation } from '@rcm/protocol'

import type { OperationHandler } from '../operation'

import { fileCopyOperation } from './tools/copy'
import { fileDeleteOperation } from './tools/delete'
import { fileFindOperation } from './tools/find'
import { fileListOperation } from './tools/list'
import { fileMkdirOperation } from './tools/mkdir'
import { fileMoveOperation } from './tools/move'
import { fileReadOperation } from './tools/read'
import { fileSearchOperation } from './tools/search'
import { fileStatOperation } from './tools/stat'
import { fileWriteOperation } from './tools/write'

/** 所有 File RPC 操作的显式路由表。 */
export const fileHandlers = {
  'file.list': fileListOperation,
  'file.stat': fileStatOperation,
  'file.read': fileReadOperation,
  'file.search': fileSearchOperation,
  'file.find': fileFindOperation,
  'file.write': fileWriteOperation,
  'file.mkdir': fileMkdirOperation,
  'file.move': fileMoveOperation,
  'file.copy': fileCopyOperation,
  'file.delete': fileDeleteOperation,
} satisfies Record<Extract<Operation, `file.${string}`>, OperationHandler>
