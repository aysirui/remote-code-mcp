import { finished } from 'node:stream/promises'
import { StringDecoder } from 'node:string_decoder'

import { resolveAdapter } from './adapters'
import { createPolicy } from './defaults'
import { SandboxError } from './errors'
import type { SandboxOptions, SandboxPolicy, SandboxResult } from './types'

export * from './errors'
export { sandboxSettingsSchema, type SandboxSettings, type DefaultPolicyOptions } from './defaults'
export { validatePolicy } from './policy'
export {
  discoverDefaultSharedPaths,
  discoverSharedPaths,
  type SharedPathCandidate,
} from './resources'
export { discoverToolPaths, type ToolPathCandidate } from './tools'
export * from './types'

/** run 统一消费双流，合并结果按单次总字节数限制，结束后等待沙箱资源释放。 */
async function run(
  options: SandboxOptions,
  onOutput?: (chunk: Buffer) => void,
): Promise<SandboxResult> {
  const limit = options.maxOutputBytes ?? 1024 * 1024
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > 64 * 1024 * 1024)
    throw new SandboxError('SANDBOX_INVALID_COMMAND', '输出字节上限无效')
  const child = await resolveAdapter().spawn(options)
  const stdout: Buffer[] = []
  const stderr: Buffer[] = []
  const output: Buffer[] = []
  let size = 0
  let truncated = false
  const collect = (target: Buffer[]) => (value: Buffer | string) => {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value)
    // 可选观察者接收原始输出，结果仍使用原有限额，不改变沙箱策略。
    onOutput?.(chunk)
    const remaining = limit - size
    if (chunk.length > remaining) truncated = true
    if (remaining <= 0) return
    const selected = chunk.subarray(0, remaining)
    target.push(selected)
    output.push(selected)
    size += selected.length
  }
  child.stdout.on('data', collect(stdout))
  child.stderr.on('data', collect(stderr))
  const decode = (chunks: Buffer[]) => {
    const decoded = Buffer.from(Buffer.concat(chunks).toString('utf8'))
    if (decoded.length > limit) truncated = true
    return new StringDecoder('utf8').write(decoded.subarray(0, limit))
  }
  try {
    const [exit] = await Promise.all([child.wait(), finished(child.stdout), finished(child.stderr)])
    return {
      ...exit,
      stdout: decode(stdout),
      stderr: decode(stderr),
      output: decode(output),
      truncated,
    }
  } finally {
    await child.dispose()
  }
}

/** 公共入口自动选择实现，策略仅在单次调用中有效。 */
export const sandbox = Object.freeze({
  detect: (policy?: SandboxPolicy) => resolveAdapter().detect(policy),
  run,
  spawn: (options: SandboxOptions) => resolveAdapter().spawn(options),
  createPolicy,
})
