/** 专用 Git 工具的统一超时错误；仅记录安全的子命令名称。 */
export class GitTimeoutError extends Error {
  readonly step: string
  constructor(step: string, cause?: unknown) {
    super('GIT_OPERATION_TIMEOUT', { cause })
    this.step = /^[a-z][a-z-]{0,40}$/.test(step) ? step : 'git'
  }
}

/** 一个操作的所有子进程共享截止时间，不重复分配完整超时。 */
export function gitRemaining(deadline: number, step: string): number {
  const remaining = deadline - Date.now()
  if (remaining <= 0) throw new GitTimeoutError(step)
  return remaining
}

/** 本地执行预算不超过 RPC 截止时间。 */
export function gitDeadline(timeoutMs: number, rpcDeadline?: number) {
  return Math.min(Date.now() + timeoutMs, rpcDeadline ?? Infinity)
}

/** 统一原生进程超时，不覆盖输出限制及其他原始 Git 异常。 */
export async function withGitTimeout<T>(step: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (
      error instanceof Error &&
      'killed' in error &&
      error.killed &&
      (!('code' in error) || error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
    )
      throw new GitTimeoutError(step, error)
    throw error
  }
}
