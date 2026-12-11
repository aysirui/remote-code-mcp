import { CommandDefinitions } from './tools/command/definitions.js'
import { DeviceDefinitions } from './tools/device/definitions.js'
import { FileDefinitions, FilePreviewDefinitions } from './tools/file/definitions.js'
import { GitBranchDefinitions } from './tools/git/branch/definitions.js'
import { GitConfigDefinitions } from './tools/git/config/definitions.js'
import { GitHistoryDefinitions } from './tools/git/history/definitions.js'
import { GitIntegrationDefinitions } from './tools/git/integration/definitions.js'
import { GitRemoteDefinitions } from './tools/git/remote/definitions.js'
import { GitStagingDefinitions } from './tools/git/staging/definitions.js'
import { GitStashDefinitions } from './tools/git/stash/definitions.js'
import { GitTagDefinitions } from './tools/git/tag/definitions.js'
import { GitWorktreeDefinitions } from './tools/git/worktree/definitions.js'
import { TaskDefinitions } from './tools/task/definitions.js'
import { WorkspaceDefinitions } from './tools/workspace/definitions.js'
import type { AccessPolicy, WorkspacePolicies } from './workspace.js'

/** 同一份操作元数据用于 RPC 白名单、权限、MCP 工具说明及各客户端文案。 */
interface OperationDefinition {
  /** 工作区权限类别。 */
  permission: keyof WorkspacePolicies
  /** 组合操作必须同时满足的其他权限。 */
  additionalPermissions?: readonly (keyof WorkspacePolicies)[]
  /** 通用操作显示名称。 */
  label: string
  /** MCP 客户端可发现的完整用途说明。 */
  description: string
  /** 原生通知及审批预览使用的摘要。 */
  summary: string
  /** 系统审批通知标题。 */
  approvalTitle: string
  /** MCP 客户端只读提示。 */
  readOnly: boolean
}

/** 各业务领域采用相同定义，所有 Git 操作具有同等地位。 */
export const OperationDefinitions = {
  ...FileDefinitions,
  ...GitWorktreeDefinitions,
  ...GitStagingDefinitions,
  ...GitHistoryDefinitions,
  ...GitConfigDefinitions,
  ...GitBranchDefinitions,
  ...GitTagDefinitions,
  ...GitStashDefinitions,
  ...GitIntegrationDefinitions,
  ...GitRemoteDefinitions,
  ...CommandDefinitions,
} as const satisfies Record<string, OperationDefinition>

/** RPC 操作名与权限映射均从同一份元数据推导。 */
export type Operation = keyof typeof OperationDefinitions
export type GitOperation = Extract<Operation, `git.${string}`>
export const Operations = Object.keys(OperationDefinitions) as Operation[]
export const operationPolicyKey = Object.fromEntries(
  Operations.map((operation) => [operation, OperationDefinitions[operation].permission]),
) as { [K in Operation]: (typeof OperationDefinitions)[K]['permission'] }

/** 返回操作需要的全部权限，组合操作不得绕过任一领域权限。 */
export function operationPolicyKeys(operation: Operation): readonly (keyof WorkspacePolicies)[] {
  const definition: OperationDefinition = OperationDefinitions[operation]
  return [definition.permission, ...(definition.additionalPermissions ?? [])]
}

/** 组合权限采用最严格策略：禁止优先，其次审批，全部允许才自动执行。 */
export function effectiveOperationPolicy(
  policies: Partial<Record<keyof WorkspacePolicies, AccessPolicy | null | undefined>>,
  operation: Operation,
): AccessPolicy {
  const values = operationPolicyKeys(operation).map((key) => policies[key])
  if (values.some((value) => value !== 'allow' && value !== 'approval')) return 'deny'
  return values.includes('approval') ? 'approval' : 'allow'
}

/** 判断是否属于已登记的设备 RPC 操作，而不是仅匹配字符串前缀。 */
export function isOperation(value: string): value is Operation {
  return Object.hasOwn(OperationDefinitions, value)
}

/** 全部 Git 专用 RPC 操作共享相同的领域标识。 */
export function isGitOperation(value: string): value is GitOperation {
  return value.startsWith('git.') && isOperation(value)
}

/** MCP 层还包含由 Server 实现的工具，但不扩大设备 RPC 白名单。 */
export const McpToolDefinitions = {
  ...OperationDefinitions,
  ...FilePreviewDefinitions,
  ...DeviceDefinitions,
  ...WorkspaceDefinitions,
  ...TaskDefinitions,
} as const

/** 已下线的历史审计事件仍保留可读名称，不重新加入可执行操作集合。 */
const historicalLabels: Readonly<Record<string, string>> = {
  'command.report_verification': '历史验收报告',
}

/** RPC 与 MCP 操作统一显示中文名称，未知标识保持原样。 */
export function operationLabel(value: string): string {
  const key = Object.hasOwn(McpToolDefinitions, value) ? value : value.replace('_', '.')
  return Object.hasOwn(McpToolDefinitions, key)
    ? McpToolDefinitions[key as keyof typeof McpToolDefinitions].label
    : Object.hasOwn(historicalLabels, key)
      ? historicalLabels[key]
      : value
}
