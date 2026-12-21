import { StringDecoder } from 'node:string_decoder'
import { types } from 'node:util'

import pino from 'pino'
import pretty from 'pino-pretty'

import type { RpcRequest } from '@rcm/protocol'

import { finishTerminalOutput, writeRuntimeOutput } from './terminal/terminal-output'

/** 本地运行诊断，可附带请求参数、命令结果和异常；不记录 HTTP 响应正文。 */
interface LogDetails {
  /** RPC ID 与 Server 的操作审计 ID 相同。 */
  requestId?: string
  /** 审批关联标识及处理结果，不包含审批正文。 */
  approvalId?: string
  /** 原生通知诊断：仅记录通知 ID、按钮和限长回调信息，不记录通知正文。 */
  notificationId?: string
  platform?: NodeJS.Platform
  branding?: string
  actions?: string[]
  action?: string
  expiresAt?: number
  response?: string | null
  activationType?: string | null
  activationValue?: string | null
  nativeAction?: string | null
  nativeButton?: string | null
  metadataKeys?: string[]
  /** 请求所属工作区的标识、名称及本机根目录。 */
  workspaceId?: string
  workspaceName?: string
  workspaceRoot?: string
  /** 当前工作区的五类授权策略及审批决定。 */
  policies?: unknown
  path?: string
  bytes?: number
  itemCount?: number
  approvalRequired?: boolean
  /** 执行结果摘要，不包含文件正文。 */
  result?: unknown
  safetyReason?: string
  blockedOptions?: string[]
  approved?: boolean
  pendingCount?: number
  source?: 'local' | 'remote' | 'system-notification'
  kind?: string
  status?: string
  /** 已验证的工具名及本机执行阶段。 */
  operation?: RpcRequest['operation']
  stage?: 'authorization' | 'validation' | 'approval' | 'execution'
  /** 固定错误码、耗时（毫秒）及安全的连接状态。 */
  code?: string
  durationMs?: number
  /** 命令退出码及执行后端是否已经截断输出。 */
  gitRemoteProgress?: string
  gitTimeoutStep?: string
  exitCode?: number | null
  truncated?: boolean
  closeCode?: number
  httpStatus?: number
  retryInMs?: number
  port?: number
  workspaceCount?: number
  /** 设备启动时的 Runtime 版本。 */
  version?: string
  nodeVersion?: string
  nodeRange?: string
  message?: string
  /** 本地 HTTP 方法、注册路由模板和响应状态。 */
  method?: string
  route?: string
  /** 客户端发送的原始请求 URL，通常为包含查询字符串的路径。 */
  url?: string
  /** Express 解析的查询参数和 JSON 请求体，仅写入本地日志。 */
  query?: unknown
  body?: unknown
  /** 原始 RPC 入参只在 Runtime 本地记录，不进入审计。 */
  payload?: unknown
  /** 实际执行的命令、参数、工作目录及本机执行时限（毫秒），仅用于本地日志。 */
  command?: {
    id?: string
    executable: string
    args: string[]
    cwd: string
    timeoutMs: number
  }
  /** 本机命令收集到的 stdout / stderr 合并输出及超时状态，由日志层独立限长。 */
  output?: string
  /** 原始进程输出字节数及日志采集是否已发生截断。 */
  outputBytes?: number
  outputTruncated?: boolean
  timedOut?: boolean
  /** 本地沙箱执行诊断，不进入远程 RPC 响应。 */
  sandboxWarnings?: readonly string[]
  sandbox?: unknown
  /** 已捕获错误的业务摘要，不包含堆栈。 */
  error?: unknown
  /** 显式记录原始异常或未处理的拒绝值，只进入本地终端日志。 */
  err?: unknown
}

/** 日志限额独立于 RPC 返回值，单位均为 UTF-8 字节。 */
const LOG_TEXT_BYTES = 2 * 1024
const LOG_COMMAND_SUCCESS_BYTES = 4 * 1024
const LOG_COMMAND_FAILURE_BYTES = 64 * 1024
const LOG_TRUNCATION_MARKER = '\n… [日志已截断] …\n'
const REDACTED = '[已隐藏]'
const credentialKey =
  /^(?:authorization|proxy[-_]?authorization|cookie|set[-_]?cookie|(?:access|refresh|device|auth|api|local)?[-_]?token|password|passwd|(?:private|client)?[-_]?secret|private[-_]?key|api[-_]?key|local[-_]?key|key|ticket|download[-_]?url|(?:.*[-_])(?:token|password|secret|api_key))$/i

/** 仅保护明确的凭据格式；普通文件名、路径、命令及诊断文本原样保留。 */
function redactText(value: string): string {
  return value
    .replace(
      /(-----BEGIN [^-]*PRIVATE KEY-----)[\s\S]*?(-----END [^-]*PRIVATE KEY-----)/g,
      '$1[已隐藏]$2',
    )
    .replace(
      /(--(?:token|password|passwd|api[-_]?key|secret|access[-_]?token|refresh[-_]?token)(?:=|\s+))(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
      '$1[已隐藏]',
    )
    .replace(/(\bBearer\s+)[^\s"',;]+/gi, '$1[已隐藏]')
    .replace(/(\bhttps?:\/\/)[^/\s@]+@/gi, '$1[已隐藏]@')
    .replace(
      /([?&](?:access_token|refresh_token|token|key|ticket|signature|sig|code)=)[^&#\s]+/gi,
      '$1[已隐藏]',
    )
    .replace(
      /(\b(?:password|passwd|(?:api|access|refresh|device)[_-]?(?:key|token)|privateSecret|clientSecret)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
      '$1[已隐藏]',
    )
}

/** 保留头尾且不切断 UTF-8 字符；长度为截断前可用文本的实际字节数。 */
export function summarizeLogText(value: string, limit = LOG_TEXT_BYTES) {
  const originalBytes = Buffer.byteLength(value)
  const safe = redactText(value)
  const bytes = Buffer.from(safe)
  if (bytes.length <= limit) return { text: safe, originalBytes, truncated: false }
  const budget = limit - Buffer.byteLength(LOG_TRUNCATION_MARKER)
  const head = new StringDecoder('utf8').write(bytes.subarray(0, Math.floor(budget / 2)))
  let start = bytes.length - Math.ceil(budget / 2)
  while ((bytes[start] & 0xc0) === 0x80) start++
  return {
    text: head + LOG_TRUNCATION_MARKER + bytes.subarray(start).toString('utf8'),
    originalBytes,
    truncated: true,
  }
}

/** 有界采集真实进程输出的头尾，独立于 RPC 结果的收集上限。 */
export function createCommandLogCapture() {
  const half = Math.floor(
    (LOG_COMMAND_FAILURE_BYTES - Buffer.byteLength(LOG_TRUNCATION_MARKER)) / 2,
  )
  let head = Buffer.alloc(0)
  let tail = Buffer.alloc(0)
  let total = 0
  return {
    /** 每个进程输出块只保留必要字节，不累计完整输出。 */
    collect(chunk: Buffer) {
      total += chunk.length
      const first = Math.min(half - head.length, chunk.length)
      if (first) head = Buffer.concat([head, chunk.subarray(0, first)])
      const rest = chunk.subarray(first)
      if (rest.length >= half) tail = Buffer.from(rest.subarray(rest.length - half))
      else if (rest.length)
        tail = Buffer.concat([tail.subarray(Math.max(0, tail.length + rest.length - half)), rest])
    },
    /** 使用原始字节计数，已省略部分以标记连接，最终由 Pino 按成功/失败限额整理。 */
    result() {
      if (!total) return undefined
      if (total <= head.length + tail.length)
        return {
          output: Buffer.concat([head, tail]).toString('utf8'),
          outputBytes: total,
          outputTruncated: false,
        }
      let start = 0
      while (start < tail.length && (tail[start] & 0xc0) === 0x80) start++
      return {
        output:
          new StringDecoder('utf8').write(head) +
          LOG_TRUNCATION_MARKER +
          tail.subarray(start).toString('utf8'),
        outputBytes: total,
        outputTruncated: true,
      }
    },
  }
}

/** 保留完整参数数组，只隐藏明确的凭据选项及其值。 */
function redactArgs(args: unknown[]): unknown[] {
  let hideNext = false
  return args.map((arg) => {
    if (hideNext) {
      hideNext = false
      return REDACTED
    }
    if (typeof arg !== 'string') return sanitizeLogValue(arg)
    const option = arg.match(/^--?([^=]+)(?:=(.*))?$/s)
    if (option && credentialKey.test(option[1])) {
      hideNext = option[2] === undefined
      return hideNext ? arg : arg.slice(0, arg.indexOf('=') + 1) + REDACTED
    }
    return redactText(arg)
  })
}

/** 只处理本地结构化日志副本；忽略正文，保留业务参数、路径和传输 ID。 */
function sanitizeLogValue(value: unknown, key = ''): unknown {
  if (credentialKey.test(key)) return REDACTED
  if (key === 'content' || key === 'preview') {
    return typeof value === 'string'
      ? { omitted: true, bytes: Buffer.byteLength(value) }
      : { omitted: true }
  }
  if (typeof value === 'string') {
    if (/^(?:path|paths|from|to|root|workspaceRoot|cwd|executable|resolvedExecutable)$/i.test(key))
      return value
    if (key === 'stack') return redactText(value)
    const summary = summarizeLogText(value)
    return summary.truncated ? summary : summary.text
  }
  if (Array.isArray(value)) {
    if (key === 'args' || key === 'resolvedArgs') return redactArgs(value)
    return value.map((item) => sanitizeLogValue(item, key))
  }
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [name, sanitizeLogValue(item, name)]),
    )
  return value
}

/** 文件及 Git 结果仅记录标量、条目数和有限文本，禁止逐条打印搜索结果或文件正文。 */
export function summarizeRpcResult(data: unknown): unknown {
  if (Array.isArray(data)) return { count: data.length }
  if (!data || typeof data !== 'object') return data
  return Object.fromEntries(
    Object.entries(data).map(([key, value]) => [
      key,
      Array.isArray(value)
        ? key === 'warnings'
          ? { count: value.length, entries: value.slice(0, 20) }
          : { count: value.length }
        : value && typeof value === 'object'
          ? summarizeRpcResult(value)
          : value,
    ]),
  )
}

/** 输出限长在 Pino 写入前执行，不修改执行结果或远程响应。 */
function formatLogDetails(details: Record<string, unknown>) {
  const { output, err, ...fields } = details
  const safe = sanitizeLogValue(fields) as Record<string, unknown>
  if (typeof output === 'string') {
    const command = details.command !== undefined
    const limit = command
      ? details.timedOut || details.exitCode !== 0
        ? LOG_COMMAND_FAILURE_BYTES
        : LOG_COMMAND_SUCCESS_BYTES
      : LOG_TEXT_BYTES
    const summary = summarizeLogText(output, limit)
    Object.assign(safe, {
      output: summary.text,
      outputBytes: details.outputBytes ?? summary.originalBytes,
      outputTruncated: details.outputTruncated === true || summary.truncated,
    })
  }
  return { ...safe, ...(err !== undefined ? { err } : {}) }
}

/** 序列化原始消息、堆栈和原因链；不展开 HTTP 客户端附带的请求及响应对象。 */
function serializeError(error: unknown): unknown {
  if (!types.isNativeError(error) && !(error instanceof Error))
    return typeof error === 'object' && error !== null
      ? { type: typeof error }
      : sanitizeLogValue(error)
  const { type, message, stack, code, path, syscall } = pino.stdSerializers.err(error)
  const cause = error.cause
  return {
    type,
    message: typeof message === 'string' ? redactText(message) : message,
    stack: typeof stack === 'string' ? redactText(stack) : stack,
    code: code ?? (cause instanceof Error && 'code' in cause ? cause.code : undefined),
    path: path ?? (cause instanceof Error && 'path' in cause ? cause.path : undefined),
    syscall: syscall ?? (cause instanceof Error && 'syscall' in cause ? cause.syscall : undefined),
  }
}

/** 提取原始消息和系统字段，供可恢复的失败使用，不记录堆栈或请求对象。 */
export function summarizeError(error: unknown): unknown {
  if (!types.isNativeError(error) && !(error instanceof Error))
    return typeof error === 'string' || error === undefined ? error : { type: typeof error }
  const cause = error.cause
  const systemError = types.isNativeError(cause) || cause instanceof Error ? cause : error
  return {
    message: systemError === error ? error.message : `${error.message}: ${systemError.message}`,
    code: 'code' in systemError ? systemError.code : undefined,
    path: 'path' in systemError ? systemError.path : undefined,
    syscall: 'syscall' in systemError ? systemError.syscall : undefined,
    rule: 'rule' in error ? error.rule : undefined,
    matchedSegment: 'matchedSegment' in error ? error.matchedSegment : undefined,
  }
}

/** 只在启动时读取本机日志级别；无效设置按 info 处理。 */
const configuredLevel = process.env.RUNTIME_LOG_LEVEL
const level = configuredLevel === 'debug' || configuredLevel === 'error' ? configuredLevel : 'info'

/** 沿用本地日志字段格式，不附带 Pino 默认的主机名和进程 ID。 */
const options = {
  base: undefined,
  messageKey: 'event',
  timestamp: () => `,"timestamp":"${new Date().toISOString()}"`,
  formatters: { level: (label: string) => ({ level: label }), log: formatLogDetails },
  serializers: { err: serializeError },
}

/** 首行只显示时间、级别和事件；交由 pino-pretty 缩进展示全部已记录字段及异常。 */
const formatTerminalLine = pretty.prettyFactory({
  messageKey: 'event',
  timestampKey: 'timestamp',
  translateTime: 'SYS:HH:MM:ss.l',
  colorize: false,
})

/** 每个输出流独立判断是否连接终端；管道和重定向保留原有 JSON。 */
function outputOptions(isTTY: boolean | undefined) {
  return isTTY ? { ...options, hooks: { streamWrite: formatTerminalLine } } : options
}

const stdout = pino(
  { ...outputOptions(process.stdout.isTTY), level },
  {
    write: (line: string) => writeRuntimeOutput(process.stdout, line),
  },
)
const stderrOptions = { ...outputOptions(process.stderr.isTTY), level: 'error' }
const stderr = pino(stderrOptions, {
  write: (line: string) => writeRuntimeOutput(process.stderr, line),
})

/** Runtime 本地诊断日志；与发送给 Server 的 RPC 错误及审计元数据相互独立。 */
export const logger = {
  /** 记录请求阶段、审批等待及重连等调试事件。 */
  debug(event: string, details?: LogDetails): void {
    stdout.debug(details ?? {}, event)
  },
  /** 记录启动、连接变更及成功完成的请求。 */
  info(event: string, details?: LogDetails): void {
    stdout.info(details ?? {}, event)
  },
  /** 记录可恢复的审批或连接异常。 */
  warn(event: string, details?: LogDetails): void {
    stdout.warn(details ?? {}, event)
  },
  /** 记录故障、稳定错误码和可用的本地原始异常。 */
  error(event: string, details?: LogDetails): void {
    stderr.error(details ?? {}, event)
  },
  /** 进程即将退出时同步写入标准错误，避免管道中的最后一条日志丢失。 */
  fatal(event: string, details: LogDetails): void {
    finishTerminalOutput()
    pino(stderrOptions, pino.destination({ dest: 2, sync: true })).error(details, event)
  },
}
