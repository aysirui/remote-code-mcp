/**
 * Windows 原生交互诊断：直接验证 SnoreToast 的进程退出状态和命名管道数据。
 * 仅在已登录桌面手工运行，不连接业务审批，不修改应用注册信息。
 */
import { spawn, spawnSync } from 'node:child_process'
import { randomInt, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import { parseArgs } from 'node:util'

const labels = { approve: '批准', deny: '拒绝', review: '查看详情' } as const

type Exit = { code: number | null; signal: NodeJS.Signals | null; atMs: number }
/** 单次管道连接传输的完整原生事件；按连接分帧，避免将超时和后续点击拼接。 */
type PipeEvent = { atMs: number; rawUtf16LE: string }

type ProbeResult = {
  exit?: Exit
  pipeConnections: number
  rawUtf16LE: string
  notificationId: number
  pipe: string
  expectedButton: string
}

/** 退出码 4 只是按钮点击；必须收到与本次通知完全匹配的原生管道数据才通过。 */
export function validateResult(result: ProbeResult) {
  const failures: string[] = []
  if (result.exit?.code !== 4 || result.exit.signal !== null)
    failures.push('原生进程未以按钮点击状态退出')
  if (!result.pipeConnections || !result.rawUtf16LE) failures.push('未收到命名管道回调')
  failures.push(
    ...validateButton(result.rawUtf16LE, result.notificationId, result.pipe, result.expectedButton),
  )
  return { passed: failures.length === 0, failures }
}

/** 匹配完整按钮事件；延迟激活不依赖原始发送进程的退出码。 */
function validateButton(
  data: string,
  notificationId: number,
  pipe: string,
  expectedButton: string,
) {
  const failures: string[] = []
  const fields = new Map<string, string>()
  let raw = data
  while (raw.endsWith('\u0000')) raw = raw.slice(0, -1)
  for (const item of raw.split(';')) {
    if (!item) continue
    const separator = item.indexOf('=')
    if (separator <= 0 || item.indexOf('=', separator + 1) !== -1) {
      failures.push('管道数据格式无效')
      continue
    }
    const key = item.slice(0, separator)
    if (fields.has(key)) failures.push('管道数据存在重复字段：' + key)
    fields.set(key, item.slice(separator + 1))
  }
  if (fields.get('action') !== 'buttonClicked') failures.push('原生动作不是 buttonClicked')
  if (fields.get('notificationId') !== String(notificationId)) failures.push('通知 ID 不匹配')
  if (fields.get('pipe') !== pipe) failures.push('回调管道名称不匹配')
  if (fields.get('button') !== expectedButton) failures.push('实际按钮与预期不匹配')
  return failures
}

/** 仅接受原始发送进程退出后到达且属于本条通知的按钮事件。 */
export function validateDelayedResult(
  result: ProbeResult,
  events: PipeEvent[],
  deadlineMs: number,
) {
  const failures: string[] = []
  const exit = result.exit
  if (!exit || exit.signal !== null || exit.code !== 3)
    failures.push('未观察到原始通知进程正常超时退出')
  const matched = events.find(
    (event) =>
      exit &&
      event.atMs > exit.atMs &&
      event.atMs <= deadlineMs &&
      validateButton(event.rawUtf16LE, result.notificationId, result.pipe, result.expectedButton)
        .length === 0,
  )
  if (!matched) failures.push('原始进程退出后未收到匹配的延迟按钮事件')
  return { passed: failures.length === 0, failures, matched }
}

const exitLabels: Record<number, string> = {
  [-1]: '执行失败',
  0: '正文点击或正常完成',
  1: '通知被隐藏',
  2: '通知被关闭',
  3: '通知超时',
  4: '按钮点击',
  5: '文本输入',
}

/** delaySeconds 为实验总时限；开启时保留管道，直至延迟回调或达到时限。 */
async function probe(
  helper: string,
  identity: string | undefined,
  expectedButton: string,
  delaySeconds?: number,
) {
  const notificationId = randomInt(1, 2147483647)
  const pipe = '\\\\.\\pipe\\notifier-diagnostic-' + randomUUID()
  const started = Date.now()
  const sockets = new Set<net.Socket>()
  const chunks: Buffer[] = []
  const events: PipeEvent[] = []
  let onEvent: (() => void) | undefined
  let pipeConnections = 0
  let exit: Exit | undefined
  let stdout = ''
  let stderr = ''
  let firstDataAtMs: number | undefined
  let lastDataAtMs: number | undefined
  let reason = 'deadline'
  const server = net.createServer((socket) => {
    pipeConnections++
    sockets.add(socket)
    const frame: Buffer[] = []
    let frameAtMs: number | undefined
    socket.on('data', (chunk: Buffer) => {
      frame.push(chunk)
      frameAtMs ??= Date.now() - started
      firstDataAtMs ??= Date.now() - started
      lastDataAtMs = Date.now() - started
      chunks.push(chunk)
    })
    socket.on('error', (error) => {
      stderr += ' PIPE_ERROR: ' + error.message
    })
    socket.on('end', () => {
      if (frameAtMs === undefined) return
      const event = { atMs: frameAtMs, rawUtf16LE: Buffer.concat(frame).toString('utf16le') }
      events.push(event)
      if (delaySeconds !== undefined) console.log('原生管道事件：' + JSON.stringify(event))
      onEvent?.()
    })
    socket.on('close', () => sockets.delete(socket))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(pipe, resolve)
  })
  console.log('\n=== ' + (identity ?? 'SnoreToast 默认应用身份') + ' ===')
  console.log(
    delaySeconds === undefined
      ? '请点击通知中的「' + expectedButton + '」'
      : '请勿点击横幅；等待原生超时退出后，从通知中心点击「' +
          expectedButton +
          '」（总时限 ' +
          delaySeconds +
          ' 秒）',
  )
  const identityArgs = identity ? ['-appID', identity] : []
  const args = [
    '-t',
    '系统通知回调诊断',
    '-m',
    (delaySeconds === undefined ? '请点击「' : '等待横幅超时，再从通知中心点击「') +
      expectedButton +
      '」（不执行任何审批）',
    '-b',
    Object.values(labels).join(';'),
    '-id',
    String(notificationId),
    ...(process.arch === 'x64' ? ['-d', 'long'] : []),
    '-silent',
    '-pipeName',
    pipe,
    ...identityArgs,
  ]
  const child = spawn(helper, args, { windowsHide: true })
  child.stdout.on('data', (chunk) => {
    stdout += chunk.toString()
  })
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString()
  })
  try {
    // 即时测试维持原有退出后观察窗口；延迟实验不因原始进程退出关闭管道。
    await new Promise<void>((resolve) => {
      let grace: ReturnType<typeof setTimeout> | undefined
      let finished = false
      const finish = (value: string) => {
        if (finished) return
        finished = true
        reason = value
        clearTimeout(deadline)
        onEvent = undefined
        if (grace) clearTimeout(grace)
        resolve()
      }
      const deadlineMs = delaySeconds === undefined ? 70000 : delaySeconds * 1000
      const deadline = setTimeout(
        () => finish('达到实验时限'),
        Math.max(0, deadlineMs - (Date.now() - started)),
      )
      if (delaySeconds !== undefined)
        onEvent = () => {
          const result = {
            exit,
            pipeConnections,
            rawUtf16LE: '',
            notificationId,
            pipe,
            expectedButton,
          }
          if (validateDelayedResult(result, events, deadlineMs).passed) finish('收到延迟按钮回调')
        }
      child.once('error', (error) => {
        stderr += error.message
        finish('原生进程启动失败')
      })
      child.once('exit', (code, signal) => {
        exit = { code, signal, atMs: Date.now() - started }
        console.log(
          '原生进程退出：' +
            (code === null
              ? String(signal)
              : (exitLabels[code] ?? '未知状态') + '（' + code + '）'),
        )
        if (finished) return
        if (delaySeconds === undefined) grace = setTimeout(() => finish('管道数据收集完成'), 8000)
        else if (code === 3 && signal === null)
          console.log(
            '原始进程已超时退出（' +
              exit.atMs +
              'ms），管道仍在监听；现在请从通知中心点击「' +
              expectedButton +
              '」',
          )
        else finish('未发生预期的原生超时退出，请重新测试')
      })
    })
    const data = Buffer.concat(chunks)
    const result: ProbeResult = {
      exit,
      pipeConnections,
      rawUtf16LE: data.toString('utf16le'),
      notificationId,
      pipe,
      expectedButton,
    }
    const verdict =
      delaySeconds === undefined
        ? validateResult(result)
        : validateDelayedResult(result, events, delaySeconds * 1000)
    console.log(
      JSON.stringify(
        {
          identity: identity ?? 'default',
          reason,
          ...result,
          pipeBytes: data.length,
          firstDataAtMs: firstDataAtMs ?? null,
          lastDataAtMs: lastDataAtMs ?? null,
          stdout,
          stderr,
          ...(delaySeconds !== undefined ? { events, delayed: verdict } : {}),
        },
        null,
        2,
      ),
    )
    if (verdict.passed)
      console.log(
        'PASS：' +
          (delaySeconds === undefined ? '原生' : '通知中心延迟') +
          '按钮「' +
          expectedButton +
          '」回调正确',
      )
    else console.error('FAIL：' + verdict.failures.join('；'))
    return verdict.passed
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    // 仅撤回本次生成的通知；等待撤回进程退出，避免与下一项对照测试重叠。
    const close = spawnSync(helper, ['-close', String(notificationId), ...identityArgs], {
      windowsHide: true,
      stdio: 'ignore',
      timeout: 5000,
    })
    if (close.error) console.warn('撤回诊断通知失败：' + close.error.message)
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      'app-id': { type: 'string' },
      'compare-default': { type: 'boolean' },
      delayed: { type: 'boolean' },
      deadline: { type: 'string', default: '120' },
      button: { type: 'string', default: 'approve' },
      help: { type: 'boolean' },
    },
  })
  if (values.help) {
    console.log(
      'test:windows [--app-id <AppUserModelID>] [--compare-default] [--button approve|deny|review] [--delayed --deadline 120]',
    )
    return
  }
  if (process.platform !== 'win32') throw Error('本测试仅支持 Windows 桌面')
  const expectedButton = labels[values.button as keyof typeof labels]
  if (!Object.hasOwn(labels, values.button) || !expectedButton) throw Error('无效按钮 ID')
  if (values['app-id'] !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,127}$/.test(values['app-id']))
    throw Error('无效应用身份')
  const delaySeconds = values.delayed ? Number(values.deadline) : undefined
  if (
    delaySeconds !== undefined &&
    (!Number.isInteger(delaySeconds) || delaySeconds < 35 || delaySeconds > 300)
  )
    throw Error('延迟实验时限需为 35 至 300 秒的整数')
  if (values.delayed && (process.arch !== 'x64' || !values['app-id'] || values['compare-default']))
    throw Error('延迟实验需使用 x64 及单个已注册的自定义应用身份')
  const packagePath = require.resolve('node-notifier/package.json')
  const { version } = JSON.parse(await readFile(packagePath, 'utf8')) as { version: string }
  const helper = path.join(
    path.dirname(packagePath),
    'vendor',
    'snoreToast',
    process.arch === 'x64' ? 'snoretoast-x64.exe' : 'snoretoast-x86.exe',
  )
  // SnoreToast -v 将版本及 CLSID 写入 stderr，而非 stdout。
  const versionResult = spawnSync(helper, ['-v'], {
    encoding: 'utf8',
    timeout: 5000,
    windowsHide: true,
  })
  console.log(
    JSON.stringify(
      {
        node: process.version,
        arch: process.arch,
        nodeNotifier: version,
        helper,
        helperVersion: [versionResult.stdout, versionResult.stderr]
          .filter(Boolean)
          .join('\n')
          .trim(),
        helperVersionExitCode: versionResult.status,
      },
      null,
      2,
    ),
  )
  if (versionResult.error || versionResult.status !== 0) throw Error('原生组件版本检测失败')
  const identities =
    values['app-id'] && values['compare-default']
      ? [values['app-id'], undefined]
      : [values['app-id']]
  let passed = 0
  for (const identity of identities)
    if (await probe(helper, identity, expectedButton, delaySeconds)) passed++
  console.log('\n原生回调测试：' + passed + '/' + identities.length + ' 通过')
  if (passed !== identities.length) process.exitCode = 1
}

if (require.main === module)
  void main().catch((error) => {
    console.error('FAIL：', error)
    process.exitCode = 1
  })
