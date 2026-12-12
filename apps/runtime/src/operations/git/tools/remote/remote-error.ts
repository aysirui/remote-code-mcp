/** Git 原生远程命令的诊断。只匹配明确错误，不猜测未知失败原因。 */
export class GitRemoteError extends Error {
  constructor(
    code: string,
    readonly diagnostic: string,
    cause: unknown,
  ) {
    super(code, { cause })
  }
}

/** 仅在原生进程返回非零退出码时分类；既有安全、状态和超时错误保持原样。 */
export async function runRemote<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (!(error instanceof Error)) throw error
    const child = error as Error & { code?: unknown; stdout?: unknown; stderr?: unknown }
    if (typeof child.code !== 'number' || child.code === 0) throw error

    const output = [child.stderr, child.stdout]
      .filter((value): value is string => typeof value === 'string' && Boolean(value))
      .join('\n')
    const detail = output || child.message
    const code = /host key verification failed|remote host identification has changed/i.test(detail)
      ? 'GIT_REMOTE_HOST_KEY_FAILED'
      : /permission denied \([^)\n]+\)|authentication failed|could not read (?:username|password)|terminal prompts disabled|http(?: error)?[: ]+40[13]|requested url returned error: 40[13]/i.test(
            detail,
          )
        ? 'GIT_REMOTE_AUTH_FAILED'
        : /could not resolve (?:host|hostname|proxy)|connection (?:timed out|refused|reset|closed)|failed to connect|network is unreachable|operation timed out/i.test(
              detail,
            )
          ? 'GIT_REMOTE_NETWORK_FAILED'
          : /repository not found|repository .* does not exist/i.test(detail)
            ? 'GIT_REMOTE_NOT_FOUND'
            : /\[rejected\].*\((?:non-fast-forward|fetch first)\)/i.test(detail)
              ? 'GIT_NON_FAST_FORWARD'
              : /\[(?:remote )?rejected\]|\[remote failure\]/i.test(detail)
                ? 'GIT_REMOTE_REJECTED'
                : 'GIT_OPERATION_FAILED'
    // 诊断信息仅进入 Runtime 本机日志；RPC 与外部通知只使用稳定错误码。
    throw new GitRemoteError(code, detail.slice(0, 8192), error)
  }
}
