import type { CommandResultErrorCode, ToolOutput } from '@rcm/protocol'

/** 已启动命令失败，保留限长结果以回复发起调用的客户端；Server 不持久化结果。 */
export class CommandResultError extends Error {
  /** @param code 稳定失败码。 @param result 已校验的、限长的命令结果。 */
  constructor(
    code: CommandResultErrorCode,
    readonly result: ToolOutput<'command.run'>,
  ) {
    super(code)
  }
}
