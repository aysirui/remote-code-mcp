import type { ToolOutput } from '@rcm/protocol'

/** 安全的 Server 工具执行错误；可附带仅供原 MCP 调用读取的命令结果。 */
export class DeviceRpcError extends Error {
  /** @param code 已校验的公开错误码。 @param commandResult 已校验的限长命令结果，不得写入审计。 */
  constructor(
    code: string,
    readonly commandResult?: ToolOutput<'command.run'>,
    /** Server 记录的命令请求编号，用于日志和审计追踪。 */
    readonly requestId?: string,
  ) {
    super(code)
  }
}
