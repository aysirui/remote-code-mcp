export type SandboxErrorCode =
  | 'SANDBOX_UNAVAILABLE'
  | 'SANDBOX_INVALID_POLICY'
  | 'SANDBOX_UNSUPPORTED_POLICY'
  | 'SANDBOX_INVALID_COMMAND'
  | 'SANDBOX_START_FAILED'
  | 'SANDBOX_PROCESS_FAILED'
  | 'SANDBOX_CLEANUP_FAILED'
  | 'SANDBOX_CANCELLED'
/** 统一错误，code 可安全用于业务分类；详细原因仅保留本机。 */
export class SandboxError extends Error {
  constructor(
    readonly code: SandboxErrorCode,
    message: string,
    cause?: unknown,
  ) {
    super(message, { cause })
    this.name = 'SandboxError'
  }
}
