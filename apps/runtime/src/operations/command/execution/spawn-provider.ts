import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { StringDecoder } from 'node:string_decoder'

import type {
  CommandExecutionCapabilities,
  CommandExecutionProvider,
  CommandExecutionRequest,
  CommandExecutionResult,
} from './types'

/** 保留参数数组语义，并处理 Windows 的 pnpm.cmd 等命令启动器。 */
const spawnCommand = createRequire(__filename)('cross-spawn') as typeof spawn

/**
 * 尽力终止命令及其子进程。
 * Unix 使用独立进程组；Windows 使用 taskkill /T。两者都不是不可逃逸的 OS 级进程容器。
 */
function terminateProcessTree(child: ReturnType<typeof spawn>, force = false) {
  if (!child.pid) return
  const signal = force ? 'SIGKILL' : 'SIGTERM'
  if (process.platform === 'win32') {
    // 首次只请求结束进程树；超时宽限期结束后再通过 /F 强制终止。
    const args = ['/PID', String(child.pid), '/T', ...(force ? ['/F'] : [])]
    const killer = spawn('taskkill.exe', args, {
      stdio: 'ignore',
      windowsHide: true,
    })
    killer.on('error', () => child.kill(signal))
    killer.on('close', (code) => {
      if (code !== 0) child.kill(signal)
    })
    return
  }
  try {
    process.kill(-child.pid, signal)
  } catch {
    child.kill(signal)
  }
}

/**
 * 当前普通 spawn 后端：负责进程启动、输出限额和超时清理，不提供文件或网络隔离。
 * 命令使用 Runtime 账号权限；是否执行由本地策略及单次审批决定。
 */
export class SpawnCommandExecutionProvider implements CommandExecutionProvider {
  readonly capabilities: CommandExecutionCapabilities = {
    processTreeTermination: 'best-effort',
    filesystemIsolation: false,
    networkIsolation: false,
    resourceLimits: false,
  }

  run(request: CommandExecutionRequest): Promise<CommandExecutionResult> {
    return new Promise((resolve, reject) => {
      const child = spawnCommand(request.executable, request.args, {
        cwd: request.cwd,
        env: request.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        detached: process.platform !== 'win32',
        windowsHide: true,
      })
      const chunks: Buffer[] = []
      let collectedBytes = 0
      let truncated = false
      const collect = (chunk: Buffer) => {
        request.onOutput?.(chunk)
        const remaining = request.outputLimitBytes - collectedBytes
        if (chunk.length > remaining) truncated = true
        if (remaining > 0) {
          const collected = chunk.subarray(0, remaining)
          chunks.push(collected)
          collectedBytes += collected.length
        }
      }
      child.stdout?.on('data', collect)
      child.stderr?.on('data', collect)

      let timedOut = false
      let forceTimer: ReturnType<typeof setTimeout> | undefined
      let cleanupTimer: ReturnType<typeof setTimeout> | undefined
      // 先尝试结束进程树，再强制结束；子进程继承的管道仍不关闭时也要及时返回超时结果。
      const timer = setTimeout(() => {
        timedOut = true
        terminateProcessTree(child)
        forceTimer = setTimeout(() => {
          terminateProcessTree(child, true)
          cleanupTimer = setTimeout(() => {
            child.off('close', finish)
            child.stdout?.destroy()
            child.stderr?.destroy()
            child.unref()
            finish(child.exitCode)
          }, 1500)
        }, 1500)
      }, request.timeoutMs)

      /** 统一释放等待计时器，保留结束前已收集的输出。 */
      function finish(code: number | null) {
        clearTimeout(timer)
        if (forceTimer) clearTimeout(forceTimer)
        if (cleanupTimer) clearTimeout(cleanupTimer)
        const decoded = Buffer.from(Buffer.concat(chunks, collectedBytes).toString('utf8'))
        // 不完整或非法的 UTF-8 字节可能扩展成替代字符；再次按字节限长，不切断字符。
        const output = new StringDecoder('utf8').write(
          decoded.subarray(0, request.outputLimitBytes),
        )
        resolve({
          exitCode: code,
          output,
          truncated: truncated || decoded.length > request.outputLimitBytes,
          timedOut,
        })
      }

      child.on('error', (error) => {
        if (timedOut) return
        clearTimeout(timer)
        reject(error)
      })
      child.on('close', finish)
    })
  }
}
