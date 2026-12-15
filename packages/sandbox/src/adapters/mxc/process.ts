import { Readable } from 'node:stream'

import { SandboxError } from '../../errors'
import type { SandboxExitResult, SandboxProcess } from '../../types'

import type { MxcProcess } from './sdk'

/** 将正式 SDK 的生命周期转换为统一句柄，等待终态和资源释放。 */
export function wrapProcess(
  native: MxcProcess,
  signal?: AbortSignal,
  warnings: readonly string[] = [],
  release: () => Promise<void> = async () => {},
): SandboxProcess {
  const stdout = native.standardOutput ?? Readable.from([])
  const stderr = native.standardError ?? Readable.from([])
  let stdinTaken = false
  let abortFailure: unknown
  let termination: 'cancelled' | 'signal' | undefined
  let settled = false
  let waiting: Promise<SandboxExitResult> | undefined
  let disposing: Promise<void> | undefined
  const kill = async (reason: 'cancelled' | 'signal' = 'signal') => {
    if (settled || termination) return
    try {
      native.kill()
      termination = reason
    } catch (cause) {
      throw new SandboxError('SANDBOX_PROCESS_FAILED', '终止沙箱进程失败', cause)
    }
  }
  const wait = () =>
    (waiting ??= (async () => {
      try {
        if (!stdinTaken) native.standardInput?.end()
        if (stdout.readableFlowing === null && stdout.listenerCount('readable') === 0)
          stdout.resume()
        if (stderr.readableFlowing === null && stderr.listenerCount('readable') === 0)
          stderr.resume()
        const exit = await native.wait()
        if (abortFailure) throw abortFailure
        return {
          exitCode: exit.exitCode,
          reason: exit.timedOut ? 'timeout' : (termination ?? 'exit'),
          diagnostics: {
            violations: { status: 'unavailable' },
            warnings: [
              ...warnings,
              ...native.warnings,
              ...(process.platform === 'win32' && exit.exitCode >>> 0 === 0xc0000142
                ? [
                    'Windows 工作负载 DLL 初始化失败 (0xC0000142)；MXC ProcessContainer 在非交互会话中存在此已知兼容性问题，请检查宿主会话及程序兼容性。',
                  ]
                : []),
            ],
          },
        }
      } catch (cause) {
        throw new SandboxError('SANDBOX_PROCESS_FAILED', '沙箱进程等待或清理失败', cause)
      } finally {
        settled = true
        signal?.removeEventListener('abort', abort)
      }
    })())
  const dispose = () =>
    (disposing ??= (async () => {
      const errors: unknown[] = []
      try {
        if (!settled) await kill()
      } catch (cause) {
        errors.push(cause)
      }
      try {
        await wait()
      } catch (cause) {
        errors.push(cause)
      }
      try {
        native.dispose()
      } catch (cause) {
        errors.push(cause)
      }
      // 只有原生等待、终止和释放全部成功，才允许删除本次运行目录。
      if (!errors.length) {
        try {
          await release()
        } catch (cause) {
          errors.push(cause)
        }
      }
      if (errors.length)
        throw new SandboxError(
          'SANDBOX_CLEANUP_FAILED',
          '沙箱资源清理或终止无法确认',
          new AggregateError(errors),
        )
    })())
  const abort = () => {
    void kill('cancelled').catch((cause) => {
      abortFailure = cause
    })
  }
  signal?.addEventListener('abort', abort, { once: true })
  if (signal?.aborted) abort()
  return {
    get stdin() {
      stdinTaken = true
      return native.standardInput ?? undefined
    },
    stdout,
    stderr,
    wait,
    kill: () => kill(),
    dispose,
  }
}
