import type { z } from 'zod'

import type { McpToolDefinitions, Operation } from '../operations.js'

import { CommandContracts } from './command/contracts.js'
import { DeviceContracts } from './device/contracts.js'
import { FileContracts, FilePreviewContract } from './file/contracts.js'
import { GitBranchContracts } from './git/branch/contracts.js'
import { GitConfigContracts } from './git/config/contracts.js'
import { GitHistoryContracts } from './git/history/contracts.js'
import { GitIntegrationContracts } from './git/integration/contracts.js'
import { GitRemoteContracts } from './git/remote/contracts.js'
import { GitStagingContracts } from './git/staging/contracts.js'
import { GitStashContracts } from './git/stash/contracts.js'
import { GitTagContracts } from './git/tag/contracts.js'
import { GitWorktreeContracts } from './git/worktree/contracts.js'
import { TaskContracts } from './task/contracts.js'
import { WorkspaceContracts } from './workspace/contracts.js'

export {
  FILE_TEXT_LIMIT_BYTES,
  FILE_BINARY_LIMIT_BYTES,
  FILE_PREVIEW_LIMIT_BYTES,
  FILE_THUMBNAIL_MAX_EDGE,
  FileTransferSchema,
  FileReadModeSchema,
  FileReadInputSchema,
  FileWriteInputSchema,
} from './file/contracts.js'
export {
  COMMAND_OUTPUT_LIMIT_BYTES,
  CommandRunInputSchema,
  type CommandRunInput,
} from './command/contracts.js'

/** 所有 RPC 契约采用相同结构，按领域统一汇总；不区分新增及原有操作。 */
const contracts = {
  ...FileContracts,
  ...GitWorktreeContracts,
  ...GitStagingContracts,
  ...GitHistoryContracts,
  ...GitConfigContracts,
  ...GitBranchContracts,
  ...GitTagContracts,
  ...GitStashContracts,
  ...GitIntegrationContracts,
  ...GitRemoteContracts,
  ...CommandContracts,
} satisfies Record<
  Operation,
  { input: z.ZodType; output: z.ZodType; mcpInput: z.ZodObject; mcpOutput: z.ZodObject }
>

/** 仅在 MCP 层存在的工具不加入设备 RPC 白名单。 */
const mcpContracts = {
  ...contracts,
  ...FilePreviewContract,
  ...DeviceContracts,
  ...WorkspaceContracts,
  ...TaskContracts,
} satisfies Record<
  keyof typeof McpToolDefinitions,
  { mcpInput: z.ZodObject; mcpOutput: z.ZodObject }
>

/** 从同一份工具契约投影 Schema，保留每个操作的具体 Zod 类型。 */
function schemas<T extends Record<string, Record<K, z.ZodType>>, K extends string>(
  source: T,
  field: K,
): { [P in keyof T]: T[P][K] } {
  return Object.fromEntries(
    Object.entries(source).map(([operation, contract]) => [operation, contract[field]]),
  ) as { [P in keyof T]: T[P][K] }
}

/** 设备 RPC 参数和原始结果，供 Server 与 Runtime 使用。 */
export const ToolInputs = schemas(contracts, 'input')
export const ToolOutputs = schemas(contracts, 'output')
/** MCP 的公开参数与结构化结果；文件流等边界转换在各领域契约中定义。 */
export const McpToolInputs = schemas(mcpContracts, 'mcpInput')
export const McpToolOutputs = schemas(mcpContracts, 'mcpOutput')
export type ToolOutput<T extends Operation = Operation> = z.infer<(typeof ToolOutputs)[T]>
