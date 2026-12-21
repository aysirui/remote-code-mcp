import { sandbox, SandboxError } from '@rcm/sandbox'

import { SpawnCommandExecutionProvider } from './spawn-provider'
import type { CommandExecutionProvider } from './types'

const ordinary = new SpawnCommandExecutionProvider()

/** 按本机授权选择执行模式；要求沙箱时不可用即拒绝，不回退普通子进程。 */
export const commandExecutionProvider: CommandExecutionProvider = {
  capabilities: ordinary.capabilities,
  async run(request) {
    if (request.sandboxPolicy === undefined) return ordinary.run(request)
    const result = await sandbox.run(
      {
        executable: request.executable,
        args: request.args,
        cwd: request.cwd,
        policy: request.sandboxPolicy,
        signal: request.signal,
        timeoutMs: request.timeoutMs,
        maxOutputBytes: request.outputLimitBytes,
      },
      request.onOutput,
    )
    if (result.reason === 'cancelled') throw new SandboxError('SANDBOX_CANCELLED', '沙箱执行已取消')
    return {
      exitCode: result.reason === 'signal' ? null : result.exitCode,
      output: result.output,
      truncated: result.truncated,
      timedOut: result.reason === 'timeout',
      sandboxWarnings: result.diagnostics.warnings,
    }
  },
}
