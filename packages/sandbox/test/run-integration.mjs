import { globSync } from 'node:fs'
import { clearLine, moveCursor } from 'node:readline'
import { run } from 'node:test'
import { spec } from 'node:test/reporters'

import { progressPrefix } from './progress.mjs'

// 各文件独立执行和报告，避免较慢的文件阻塞另一进程的实时输出。
const files = globSync('test/*.integration.mjs')
if (!files.length) throw Error('找不到沙箱集成测试')
const started = performance.now()
let passed = 0
let failed = 0
let skipped = 0
const interactive = process.stdout.isTTY && !process.env.CI && process.env.TERM !== 'dumb'
const active = new Map()
const frames = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
let rows = 0

/** 终端与 CI 均从该用例首次上报开始计算累计秒数，切换检查项时保持连续。 */
function elapsed(since) {
  return ((performance.now() - since) / 1000).toFixed(1) + 's'
}

/** 只清除底部临时状态行，保留已经输出的断言、错误栈和测试结果。 */
function clearProgress() {
  if (!rows) return
  for (let i = 0; i < rows; i++) {
    moveCursor(process.stdout, 0, -1)
    clearLine(process.stdout, 0)
  }
  rows = 0
}

/** 父进程统一刷新所有任务。限制中英文检查项的显示宽度，防止自动折行破坏光标定位。 */
function renderProgress() {
  if (!active.size && !rows) return
  process.stdout.cork()
  clearProgress()
  const now = performance.now()
  const frame = frames[Math.floor(now / 90) % frames.length]
  const lines = []
  for (const { group, message, since } of active.values()) {
    const label = group + ' · ' + message
    const prefix = frame + ' ' + elapsed(since) + ' '
    let remaining = process.stdout.columns - prefix.length - 3
    if (remaining < 1) continue
    let text = ''
    for (const char of label) {
      remaining -= char.charCodeAt(0) > 127 ? 2 : 1
      if (remaining < 0) {
        text += '…'
        break
      }
      text += char
    }
    lines.push(prefix + text)
  }
  if (lines.length) process.stdout.write(lines.join('\n') + '\n')
  rows = lines.length
  process.stdout.uncork()
}

/** 交互终端只刷新当前检查项。非交互环境保留原有逐步日志，便于 CI 回溯。 */
async function report(file) {
  const stream = run({ files: [file] })
  /** 子进程输出可能跨块或合并多行，按完整行识别进度，其他日志交给原生报告器。 */
  async function* events(source) {
    let pending = ''
    for await (const event of source) {
      const { type, data } = event
      if (type === 'test:pass') {
        if (data.skip) skipped++
        else passed++
      }
      if (type === 'test:fail') {
        failed++
        process.exitCode = 1
      }
      if (type === 'test:stdout') {
        const lines = (pending + data.message).split('\n')
        pending = lines.pop()
        for (const line of lines) {
          if (!line.startsWith(progressPrefix)) {
            yield { type, data: { ...data, message: line + '\n' } }
            continue
          }
          const { group, message } = JSON.parse(line.slice(progressPrefix.length))
          const previous = active.get(file)
          const since = previous?.group === group ? previous.since : performance.now()
          active.set(file, { group, message, since })
          if (!interactive) console.log(`[${group} · ${elapsed(since)}] ${message}`)
        }
        continue
      }
      yield event
    }
    if (pending) yield { type: 'test:stdout', data: { file, message: pending } }
  }
  try {
    for await (const chunk of stream.compose(events).compose(spec)) {
      clearProgress()
      process.stdout.write(chunk)
    }
  } finally {
    // 上一用例的结果可能晚于下一用例的进度到达，仅在整个文件结束时移除状态行。
    active.delete(file)
  }
}

console.log(
  `沙箱集成测试 · ${process.platform} ${process.arch} · Node ${process.version} · ${files.length} 个测试文件并行执行`,
)
const timer = interactive ? setInterval(renderProgress, 90) : undefined
try {
  await Promise.all(files.map(report))
} finally {
  clearInterval(timer)
  clearProgress()
}
console.log(
  `沙箱集成测试结束 · 通过 ${passed} · 失败 ${failed} · 跳过 ${skipped} · 总耗时 ${((performance.now() - started) / 1000).toFixed(1)} 秒`,
)
