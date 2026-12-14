import { z } from 'zod'

import type { GitOperation } from './operations.js'

/** 用户可调整的运行配置：默认值、范围和中文名称统一维护。时间为毫秒，容量为字节。 */
export const runtimeSettingDefinitions = {
  fileTextLimitBytes: { default: 524288, min: 65536, max: 2 * 1024 * 1024, label: '文本读写上限' },
  fileBinaryLimitBytes: {
    default: 67108864,
    min: 1048576,
    max: 268435456,
    label: '二进制文件上限',
  },
  filePreviewLimitBytes: { default: 524288, min: 65536, max: 524288, label: '媒体预览上限' },
  fileTransferTtlMs: { default: 300000, min: 60000, max: 1800000, label: '传输凭据有效期' },
  searchMaxResults: { default: 100, min: 10, max: 1000, label: '搜索结果数' },
  searchMaxPaths: { default: 2000, min: 100, max: 50000, label: '搜索路径数' },
  searchMaxFileBytes: {
    default: 262144,
    min: 65536,
    max: 4 * 1024 * 1024,
    label: '搜索单文件上限',
  },
  searchMaxLineLength: { default: 250, min: 100, max: 500, label: '搜索匹配行长度' },
  approvalTimeoutMs: { default: 300000, min: 60000, max: 900000, label: '审批超时' },
  rpcTimeoutMs: { default: 300000, min: 30000, max: 1800000, label: '普通 RPC 超时' },
  commandTimeoutMs: { default: 60000, min: 1000, max: 1200000, label: '默认命令超时' },
  commandOutputLimitBytes: { default: 49152, min: 8192, max: 262144, label: '命令输出上限' },
  buildTimeoutMs: { default: 600000, min: 1000, max: 1200000, label: '构建超时' },
  testTimeoutMs: { default: 600000, min: 1000, max: 1200000, label: '测试超时' },
  typecheckTimeoutMs: { default: 600000, min: 1000, max: 1200000, label: '类型检查超时' },
  lintTimeoutMs: { default: 600000, min: 1000, max: 1200000, label: '代码检查超时' },
  formatTimeoutMs: { default: 120000, min: 1000, max: 1200000, label: '格式化超时' },
  fileListMaxEntries: { default: 500, min: 10, max: 2000, label: '目录列表上限' },
  /** 文件变更检查预算包含目标本身；递归删除条目上限只能收紧。 */
  fileMutationMaxEntries: { default: 1000, min: 10, max: 10000, label: '移动及删除检查项数上限' },
  fileDeleteSnapshotLimitBytes: {
    default: 64 * 1024 * 1024,
    min: 1024 * 1024,
    max: 256 * 1024 * 1024,
    label: '删除快照总字节上限',
  },
  fileDeleteMaxEntries: {
    default: 20,
    min: 0,
    max: 20,
    label: '递归删除目录项上限',
  },
  gitStatusLimitBytes: {
    default: 256 * 1024,
    min: 64 * 1024,
    max: 1024 * 1024,
    label: 'Git Status 输出上限',
  },
  gitLogMaxEntries: { default: 50, min: 10, max: 200, label: 'Git Log 最大提交数' },
  gitDiffMaxFiles: { default: 2000, min: 100, max: 5000, label: 'Git Diff 最大差异文件数' },
  gitAddMaxFiles: { default: 50, min: 1, max: 100, label: 'Git Add 单次文件数' },
  gitCommitMaxFiles: { default: 100, min: 1, max: 500, label: 'Git Commit 暂存文件数' },
  gitReadTimeoutMs: { default: 30000, min: 5000, max: 120000, label: 'Git 查询超时' },
  gitAddTimeoutMs: { default: 60000, min: 5000, max: 180000, label: 'Git 暂存超时' },
  gitCommitTimeoutMs: { default: 60000, min: 5000, max: 180000, label: 'Git 提交超时' },
  gitMutationTimeoutMs: { default: 60000, min: 5000, max: 180000, label: 'Git 本地修改超时' },
  gitRemoteTimeoutMs: { default: 180000, min: 10000, max: 600000, label: 'Git 远程同步超时' },
  gitDiffLimitBytes: { default: 524288, min: 65536, max: 2 * 1024 * 1024, label: 'Git Diff 上限' },
  gitAddFileLimitBytes: {
    default: 5242880,
    min: 1048576,
    max: 67108864,
    label: 'Git 暂存单文件上限',
  },
  gitAddTotalLimitBytes: {
    default: 20971520,
    min: 5242880,
    max: 268435456,
    label: 'Git 暂存总量上限',
  },
} as const

/** 配置字段及其有效数值。 */
export type RuntimeSettings = { [K in keyof typeof runtimeSettingDefinitions]: number }
const keys = Object.keys(runtimeSettingDefinitions) as (keyof RuntimeSettings)[]
/** 未设置时保持现有行为。 */
export const DEFAULT_SETTINGS = Object.freeze(
  Object.fromEntries(
    keys.map((key) => [key, runtimeSettingDefinitions[key].default]),
  ) as RuntimeSettings,
)
/** 完整配置契约；拒绝未知字段及超出系统资源预算的数值。 */
export const RuntimeSettingsSchema = z
  .object(
    Object.fromEntries(
      keys.map((key) => {
        const { min, max } = runtimeSettingDefinitions[key]
        return [key, z.number().int().min(min).max(max)]
      }),
    ) as { [K in keyof RuntimeSettings]: z.ZodNumber },
  )
  .strict()
/** 用户和工作区仅保存覆盖项。 */
export const RuntimeSettingsOverrideSchema = RuntimeSettingsSchema.partial()
/** 读取持久化覆盖项，保留旧删除阈值的收紧配置并输出新字段名。 */
export function storedRuntimeSettings(stored?: Partial<RuntimeSettings> | null) {
  const { fileDeleteApprovalThreshold, ...overrides } = (stored ??
    {}) as Partial<RuntimeSettings> & {
    fileDeleteApprovalThreshold?: number
  }
  if (overrides.fileDeleteMaxEntries === undefined && fileDeleteApprovalThreshold !== undefined)
    overrides.fileDeleteMaxEntries = fileDeleteApprovalThreshold
  return RuntimeSettingsOverrideSchema.parse(overrides)
}

/** 按系统、用户、工作区顺序计算有效配置。 */
export function resolveRuntimeSettings(
  user?: Partial<RuntimeSettings> | null,
  workspace?: Partial<RuntimeSettings> | null,
): RuntimeSettings {
  return RuntimeSettingsSchema.parse({
    ...DEFAULT_SETTINGS,
    ...storedRuntimeSettings(user),
    ...storedRuntimeSettings(workspace),
  })
}

/** RPC 允许后续版本新增字段；缺失字段仍取本机版本默认值，管理接口则严格拒绝未知字段。 */
export const RpcRuntimeSettingsSchema = RuntimeSettingsSchema.partial()
  .strip()
  .transform((settings) => resolveRuntimeSettings(settings))

/** Git 操作执行预算：按业务类型区分，不以读写权限代替超时配置。 */
export function gitOperationTimeoutMs(operation: GitOperation, settings: RuntimeSettings): number {
  switch (operation) {
    case 'git.add':
      return settings.gitAddTimeoutMs
    case 'git.commit':
      return settings.gitCommitTimeoutMs
    case 'git.switch':
    case 'git.restore':
      return settings.gitMutationTimeoutMs
    case 'git.pull':
    case 'git.push':
      return settings.gitRemoteTimeoutMs
    default:
      return settings.gitReadTimeoutMs
  }
}

/** 远程操作的审批计划仅做本地校验，无须占用网络同步预算。 */
export function gitPreparationTimeoutMs(
  operation: GitOperation,
  settings: RuntimeSettings,
): number {
  return operation === 'git.pull' || operation === 'git.push'
    ? settings.gitMutationTimeoutMs
    : gitOperationTimeoutMs(operation, settings)
}

/** RPC 覆盖前检、审批等待、审批资源复核及执行，另预留响应时间。 */
export function gitRpcTimeoutMs(operation: GitOperation, settings: RuntimeSettings): number {
  return Math.max(
    settings.rpcTimeoutMs,
    settings.approvalTimeoutMs +
      3 * gitPreparationTimeoutMs(operation, settings) +
      gitOperationTimeoutMs(operation, settings) +
      15000,
  )
}
