import { z } from 'zod'

import { DeviceNotificationStateSchema } from './notifications.js'
import { Operations } from './operations.js'
import { DEFAULT_SETTINGS, RpcRuntimeSettingsSchema } from './settings.js'
import { WorkspacePublicSchema } from './workspace.js'

/** 控制消息上限，为 UTF-8 文本的最坏 JSON 转义及信封留出空间。 */
// UTF-8 文本经 JSON 转义最坏可膨胀至 6 倍；为 2 MiB 正文及协议元数据预留空间。
export const RPC_MESSAGE_LIMIT_BYTES = 16 * 1024 * 1024

/** 普通 RPC 等待预算，也是 Runtime 本机单次审批的最长等待时间。 */
export const RPC_APPROVAL_TIMEOUT_MS = DEFAULT_SETTINGS.approvalTimeoutMs

/** 仅本机登记项可设置的命令执行上限；远程工具参数不接受超时配置。 */
export const COMMAND_MAX_TIMEOUT_MS = 20 * 60_000

/** 包含完整审批、执行及 15 秒清理和回传余量的命令 RPC 预算。 */
export const COMMAND_RPC_TIMEOUT_MS = RPC_APPROVAL_TIMEOUT_MS + COMMAND_MAX_TIMEOUT_MS + 15_000

/** 已启动的命令在这些失败情形下仍可返回部分结果，但不得持久化。 */
export const CommandResultErrorCodeSchema = z.enum([
  'COMMAND_EXIT_NONZERO',
  'COMMAND_PROCESS_TERMINATED',
  'COMMAND_TIMEOUT',
])

/** 可携带命令结果的稳定错误码。 */
export type CommandResultErrorCode = z.infer<typeof CommandResultErrorCodeSchema>

/**
 * 可向 MCP 客户端公开的稳定执行错误码。
 * 本地文件绝对路径、原始异常正文和命令参数不得经此通道上传。
 */
export const RpcPublicErrorCodes = [
  'WORKSPACE_NOT_FOUND',
  'WORKSPACE_DISABLED',
  'WORKSPACE_PERMISSION_REVOKED',
  'WORKSPACE_ID_MISMATCH',
  'PERMISSION_DENIED',
  'POLICY_DENIED',
  'REQUEST_EXPIRED',
  'CONNECTION_REPLACED',
  'APPROVAL_DENIED_OR_EXPIRED',
  'APPROVAL_DENIED',
  'APPROVAL_EXPIRED',
  'APPROVAL_RESOURCE_CHANGED',
  'EXPECTED_SHA256_REQUIRED',
  // 工作区目标或其父目录不存在，用于文件工具及原文件传输。
  'FILE_NOT_FOUND',
  'FILE_CONFLICT',
  'FILE_CHANGED',
  'FILE_TOO_LARGE',
  'INVALID_UTF8',
  'NOT_REGULAR_FILE',
  'FILE_PREVIEW_UNSUPPORTED',
  'FILE_TRANSFER_FAILED',
  'FILE_SIZE_MISMATCH',
  'NOT_DIRECTORY',
  'INVALID_PATH',
  'INVALID_MOVE',
  'DESTINATION_EXISTS',
  'WORKSPACE_ROOT_PROTECTED',
  'SYMLINK_DENIED',
  'SENSITIVE_PATH_DENIED',
  'HARD_DENY_HARDLINK',
  'HARD_DENY_RUNTIME_DATA',
  'HARD_DENY_WORKSPACE_ROOT_CHANGED',
  'OUTSIDE_WORKSPACE',
  'HIGH_RISK_DELETE_DENIED',
  'DELETE_TARGET_CHANGED_DURING_APPROVAL',
  'DELETE_SNAPSHOT_TOO_LARGE',
  'TOO_MANY_ENTRIES',
  'UNSUPPORTED_FILE_TYPE',
  'INVALID_FILE_HASH',
  'TOO_MANY_PENDING_WRITE_APPROVALS',
  'UNSUPPORTED_OPERATION',
  'INVALID_TOOL_ARGUMENTS',
  'INVALID_TOOL_RESULT',
  'FILE_OPERATION_FAILED',
  'GIT_OPERATION_FAILED',
  'GIT_REMOTE_AUTH_FAILED',
  'GIT_REMOTE_HOST_KEY_FAILED',
  'GIT_REMOTE_NETWORK_FAILED',
  'GIT_REMOTE_NOT_FOUND',
  'GIT_REMOTE_REJECTED',
  'COMMAND_CONFIGURATION_FAILED',
  'COMMAND_NOT_ALLOWED',
  'COMMAND_APPROVAL_REQUIRED',
  'COMMAND_SAFETY_DENIED',
  'INVALID_COMMAND',
  'INVALID_COMMAND_TIMEOUT',
  'SHELL_EXECUTABLE_DENIED',
  'WORKSPACE_NOT_DIRECTORY',
  'COMMAND_START_FAILED',
  // 沙箱错误仅同步稳定代码，详细路径及第三方错误留在本机。
  'SANDBOX_UNAVAILABLE',
  'SANDBOX_INVALID_POLICY',
  'SANDBOX_UNSUPPORTED_POLICY',
  'SANDBOX_INVALID_COMMAND',
  'SANDBOX_START_FAILED',
  'SANDBOX_PROCESS_FAILED',
  'SANDBOX_CLEANUP_FAILED',
  'SANDBOX_CANCELLED',
  ...CommandResultErrorCodeSchema.options,
  'HARD_DENY_INVALID_PARENT',
  'HARD_DENY_SENSITIVE_GIT_PATH',
  'GIT_REPOSITORY_OUTSIDE_WORKSPACE',
  'GIT_FILTERS_NOT_ALLOWED',
  'GIT_TOO_MANY_FILES',
  'GIT_OPERATION_TIMEOUT',
  'HARD_DENY_INVALID_PATH',
  'HARD_DENY_PATH_SEGMENT',
  'HARD_DENY_SYMLINK',
  'HARD_DENY_SYMLINK_ESCAPE',
  'HARD_DENY_OUTSIDE_WORKSPACE',
  'INVALID_GIT_LOG_LIMIT',
  'GIT_NOTHING_STAGED',
  'GIT_TOO_MANY_STAGED_FILES',
  'GIT_ADD_REGULAR_FILES_ONLY',
  'GIT_ADD_FILE_TOO_LARGE',
  'GIT_ADD_TOTAL_TOO_LARGE',
  'GIT_STATE_CHANGED_DURING_APPROVAL',
  'GIT_UNSAFE_CONFIGURATION',
  'GIT_UNSAFE_REPOSITORY',
  'GIT_UNSAFE_TREE',
  'GIT_DIRTY_WORKTREE',
  'GIT_INVALID_REF',
  'GIT_REF_EXISTS',
  'GIT_REF_NOT_FOUND',
  'GIT_NON_FAST_FORWARD',
  'GIT_UNSUPPORTED_REMOTE',
  'GIT_OUTPUT_LIMIT',
  'GIT_OPERATION_IN_PROGRESS',
  'GIT_NOTHING_TO_STASH',
  'GIT_CONFLICT',
] as const

/** 识别允许跨越设备边界的错误码，无法匹配时返回指定的安全兜底码。 */
export function rpcPublicErrorCode(
  message: string | undefined,
  fallback: (typeof RpcPublicErrorCodes)[number] | 'EXECUTION_FAILED' = 'EXECUTION_FAILED',
): string {
  return message && (RpcPublicErrorCodes as readonly string[]).includes(message)
    ? message
    : fallback
}

/** 共享的错误分类；资源超限不是安全违规，权限或审批拒绝与安全边界分开。 */
export function rpcErrorCategory(
  code?: string | null,
): 'security' | 'permission' | 'resource' | 'execution' {
  if (
    code?.startsWith('HARD_DENY_') ||
    [
      'GIT_REPOSITORY_OUTSIDE_WORKSPACE',
      'GIT_FILTERS_NOT_ALLOWED',
      'GIT_UNSAFE_CONFIGURATION',
      'GIT_UNSAFE_REPOSITORY',
      'GIT_UNSAFE_TREE',
      'GIT_UNSUPPORTED_REMOTE',
      'SYMLINK_DENIED',
      'OUTSIDE_WORKSPACE',
      'SENSITIVE_PATH_DENIED',
      'INVALID_PATH',
      'HIGH_RISK_DELETE_DENIED',
      'WORKSPACE_ROOT_PROTECTED',
      'COMMAND_SAFETY_DENIED',
      'SHELL_EXECUTABLE_DENIED',
    ].includes(code ?? '')
  )
    return 'security'
  if (
    [
      'POLICY_DENIED',
      'PERMISSION_DENIED',
      'WORKSPACE_DISABLED',
      'WORKSPACE_PERMISSION_REVOKED',
      'DEVICE_REVOKED',
      'APPROVAL_DENIED',
      'APPROVAL_DENIED_OR_EXPIRED',
      'APPROVAL_EXPIRED',
      'COMMAND_NOT_ALLOWED',
      'COMMAND_APPROVAL_REQUIRED',
    ].includes(code ?? '')
  )
    return 'permission'
  if (
    [
      'GIT_TOO_MANY_FILES',
      'GIT_TOO_MANY_STAGED_FILES',
      'GIT_ADD_FILE_TOO_LARGE',
      'GIT_ADD_TOTAL_TOO_LARGE',
      'FILE_TOO_LARGE',
      'TOO_MANY_ENTRIES',
      'DELETE_SNAPSHOT_TOO_LARGE',
      'GIT_OPERATION_TIMEOUT',
      'REQUEST_EXPIRED',
      'COMMAND_TIMEOUT',
      'GIT_DIFF_OUTPUT_LIMIT',
      'GIT_OUTPUT_LIMIT',
    ].includes(code ?? '')
  )
    return 'resource'
  return 'execution'
}

/** 审计仍使用原有成功/失败字段；成功的非完整结果以脱敏结果码标记，无需存储补丁。 */
export const PARTIAL_RESULT_CODE = 'RESULT_PARTIAL'
export type OperationOutcome = 'success' | 'partial' | 'blocked' | 'denied' | 'failed'
export function operationOutcome(
  status: 'success' | 'failed',
  code?: string | null,
): OperationOutcome {
  if (status === 'success') return code === PARTIAL_RESULT_CODE ? 'partial' : 'success'
  const category = rpcErrorCategory(code)
  return category === 'security' ? 'blocked' : category === 'permission' ? 'denied' : 'failed'
}

/**
 * Server 向 Runtime 发起的 RPC 请求。
 * deadlineAt 是毫秒时间戳，过期请求必须在执行前拒绝。
 */
export const RpcRequestSchema = z.object({
  kind: z.literal('request'),
  /** 五类权限版本，旧 Runtime 必须拒绝此版本的执行请求。 */
  version: z.literal(2),
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  operation: z.enum(Operations),
  payload: z.unknown(),
  deadlineAt: z.number(),
  /** Server 解析的本次请求有效运行配置，旧请求沿用默认值。 */
  settings: RpcRuntimeSettingsSchema.optional(),
  /** 仅有已启用的通知渠道时，允许 Runtime 回传限长的审批及命令通知详情。 */
  notifyApproval: z.literal(true).optional(),
})

/** Runtime 为已绑定渠道生成的临时审批详情，可包含完整命令，与持久化审计分开。 */
export const ApprovalNoticeSchema = z.object({
  kind: z.literal('approval-notice'),
  requestId: z.string().uuid(),
  approvalId: z.string().uuid(),
  summary: z.string().min(1).max(3000),
  expiresAt: z.number().int(),
})

/** Runtime 结算审批后同步结果；批准不代表执行成功。 */
export const ApprovalClosedSchema = z.object({
  kind: z.literal('approval-closed'),
  requestId: z.string().uuid(),
  approvalId: z.string().uuid(),
  status: z.enum(['approved', 'denied', 'expired', 'cancelled']),
})

/** Server 转发经过绑定校验的渠道决定；Runtime 仍检查请求、期限及本机策略。 */
export const ApprovalAnswerSchema = z.object({
  kind: z.literal('approval-answer'),
  requestId: z.string().uuid(),
  approvalId: z.string().uuid(),
  approved: z.boolean(),
})

/** 渠道卡片摘要。 */
export type ApprovalNotice = z.infer<typeof ApprovalNoticeSchema>
/** 共享审批事件；仅在启用通知时通过设备连接转发。 */
export type ApprovalEvent = ApprovalNotice | z.infer<typeof ApprovalClosedSchema>

/** 与审批卡片共用的命令展示格式，不用于 Shell 执行或持久化审计。 */
export function formatApprovalCommand(executable: string, args: readonly string[]): string {
  return [executable, ...args]
    .map((part) => (/^[a-zA-Z0-9_./:@=-]+$/.test(part) ? part : JSON.stringify(part)))
    .join(' ')
}

/** 命令执行方式及实际执行耗时，仅用于临时结果通知。 */
export const CommandExecutionInfoSchema = z.object({
  mode: z.enum(['builtin', 'custom', 'automatic', 'approved']),
  durationMs: z.number().int().nonnegative(),
  /** 仅启用通知时返回实际完整命令，不进入工具结果、审计或 Server 日志。 */
  commandText: z.string().max(62000).optional(),
  /** Runtime 的固定风险规则原因，仅用于临时拦截通知。 */
  safetyReason: z.string().max(500).optional(),
})
export type CommandExecutionInfo = z.infer<typeof CommandExecutionInfoSchema>

/** Git 提交成功后的实际分支和对象 ID，仅供临时结果通知。 */
export const GitCommitReceiptSchema = z.object({
  branch: z.string().max(1024).describe('Git 实际提交分支，分离 HEAD 时使用 HEAD'),
  hash: z
    .string()
    .regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
    .describe('完整提交对象 ID'),
})
export type GitCommitReceipt = z.infer<typeof GitCommitReceiptSchema>

/** 仅报告已确认的远程拉取执行进度，不推断失败的子进程是否有副作用。 */
export const GitRemoteProgressSchema = z.enum(['fetching', 'fetched', 'merging', 'merged'])
export type GitRemoteProgress = z.infer<typeof GitRemoteProgressSchema>

/** Git 结果通知使用的临时数据，执行耗时从本地进入执行阶段开始计算。 */
export const GitExecutionInfoSchema = z.object({
  durationMs: z.number().int().nonnegative().describe('Runtime 执行耗时，毫秒'),
  safetyReason: z.string().max(500).optional(),
  blockedOptions: z.array(z.string().max(160)).max(12).optional(),
  remoteProgress: GitRemoteProgressSchema.optional(),
  timeoutStep: z
    .string()
    .regex(/^[a-z][a-z-]{0,40}$/)
    .optional(),
  receipt: GitCommitReceiptSchema.optional().describe('成功提交时的实际引用和对象 ID'),
})
export type GitExecutionInfo = z.infer<typeof GitExecutionInfoSchema>

/**
 * Runtime 返回的 RPC 响应。
 * 使用请求 ID 关联待处理请求；Server 仍需验证连接归属。
 * data 通常仅在成功时使用；已启动命令的特定失败可携带部分执行结果。
 */
export const RpcResponseSchema = z.object({
  kind: z.literal('response'),
  id: z.string(),
  success: z.boolean(),
  data: z.unknown().optional(),
  commandAudit: z
    .object({ executable: z.string().max(260), args: z.array(z.string().max(500)).max(20) })
    .optional(),
  commandExecution: CommandExecutionInfoSchema.optional(),
  gitExecution: GitExecutionInfoSchema.optional(),
  error: z.object({ code: z.string(), message: z.string() }).optional(),
})

/** 设备连接建立后同步的状态快照，最多包含 100 个工作区。 */
export const HelloSchema = z.object({
  kind: z.literal('hello'),
  workspaces: z.array(WorkspacePublicSchema).max(100),
  runtimeVersion: z.string(),
  notifications: DeviceNotificationStateSchema.optional(),
})

/** Server 发给设备的请求类型。 */
export type RpcRequest = z.infer<typeof RpcRequestSchema>

/** 设备返回给 Server 的响应类型。 */
export type RpcResponse = z.infer<typeof RpcResponseSchema>
