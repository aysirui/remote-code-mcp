/**
 * Windows 通知真实交互诊断：对比自定义身份与默认身份的原生命名管道回调。
 * 仅发送测试通知，不连接 Runtime 审批队列，不执行用户命令，不手动修改注册表。
 * 必须在本机已登录的 Windows 桌面运行，不能用无人值守 CI 代替点击。
 */
import { spawn, spawnSync } from 'node:child_process'
import { randomInt, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)

if (process.platform !== 'win32') {
  console.error('本测试仅支持 Windows 桌面。')
  process.exit(1)
}

const packagePath = require.resolve('node-notifier/package.json')
const { version } = require(packagePath)
// 与 node-notifier 12.1.0 的 WindowsToaster 实际二进制选择保持一致。
const helper = path.join(
  path.dirname(packagePath),
  'vendor',
  'snoreToast',
  os.arch() === 'x64' ? 'snoretoast-x64.exe' : 'snoretoast-x86.exe',
)
const appId = process.argv[2] === '--app-id' ? process.argv[3] : undefined
const helperVersion = spawnSync(helper, ['-v'], { encoding: 'utf8', timeout: 5000 })

console.log(
  JSON.stringify(
    {
      node: process.version,
      arch: os.arch(),
      nodeNotifier: version,
      helper,
      helperVersion: helperVersion.stdout?.trim(),
      helperVersionExitCode: helperVersion.status,
    },
    null,
    2,
  ),
)

/**
 * 独立监听原生回调，记录通知进程退出前后的管道数据。
 * 进程退出后额外保留管道 8 秒，用于识别 node-notifier 提前读取的竞态。
 * 每次只显示一条诊断通知，通知关闭和进程退出本身不视为按钮成功。
 * @param {string} name 对照测试名称
 * @param {string | undefined} identity 自定义应用 ID，省略则使用 SnoreToast 默认身份
 */
async function probe(name, identity) {
  const id = randomInt(1, 2147483647)
  const pipe = '\\\\.\\pipe\\rcm-notification-diagnostic-' + randomUUID()
  const started = Date.now()
  const sockets = new Set()
  const chunks = []
  let connected = 0
  let exit
  let firstDataAt
  let lastDataAt
  let stdout = ''
  let stderr = ''
  let child
  let deadline
  let grace
  let finished = false

  const server = net.createServer((socket) => {
    connected++
    sockets.add(socket)
    socket.on('data', (chunk) => {
      firstDataAt ??= Date.now() - started
      lastDataAt = Date.now() - started
      chunks.push(chunk)
    })
    socket.on('error', (error) => {
      console.error('PIPE_ERROR:', error.message)
    })
    socket.on('close', () => sockets.delete(socket))
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(pipe, resolve)
  })

  console.log('\n=== ' + name + '：请点击通知里的 Approve 按钮 ===')
  await new Promise((resolve) => {
    const finish = (reason) => {
      if (finished) return
      finished = true
      clearTimeout(deadline)
      clearTimeout(grace)
      for (const socket of sockets) socket.destroy()
      server.close()
      if (child && child.exitCode === null && child.signalCode === null) child.kill()
      const data = Buffer.concat(chunks)
      console.log(
        JSON.stringify(
          {
            test: name,
            identity: identity ?? 'default',
            reason,
            exit,
            pipeConnections: connected,
            pipeBytes: data.length,
            firstDataAtMs: firstDataAt ?? null,
            lastDataAtMs: lastDataAt ?? null,
            rawUtf16LE: data.toString('utf16le'),
            stdout,
            stderr,
          },
          null,
          2,
        ),
      )
      // 仅撤回本次诊断生成的通知 ID，不清空其他通知。
      const close = spawn(
        helper,
        ['-close', String(id), ...(identity ? ['-appID', identity] : [])],
        {
          windowsHide: true,
          stdio: 'ignore',
        },
      )
      close.on('error', (error) => console.error('CLOSE_ERROR:', error.message))
      close.unref()
      resolve()
    }
    const args = [
      '-t',
      'RCM Windows callback diagnostic',
      '-m',
      name + ': click Approve (no actual approval)',
      '-b',
      'Deny;Approve;Review',
      '-id',
      String(id),
      '-d',
      'long',
      '-silent',
      '-pipeName',
      pipe,
      ...(identity ? ['-appID', identity] : []),
    ]
    // x86 旧版 SnoreToast 不支持 -d。
    if (os.arch() !== 'x64') args.splice(args.indexOf('-d'), 2)
    child = spawn(helper, args, { windowsHide: true })
    child.stdout.on('data', (data) => {
      stdout += data.toString()
    })
    child.stderr.on('data', (data) => {
      stderr += data.toString()
    })
    child.on('error', (error) => {
      stderr += error.message
      finish('spawn_error')
    })
    child.on('exit', (code, signal) => {
      exit = { code, signal, atMs: Date.now() - started }
      console.log('HELPER_EXIT:', JSON.stringify(exit))
      if (!finished) grace = setTimeout(() => finish('after_exit_grace'), 8000)
    })
    deadline = setTimeout(() => finish('deadline'), 45000)
  })
}

// 优先测试 RCM 当前注册身份，再测试默认身份，避免默认快捷方式注册影响第一次结果。
if (appId) await probe('Custom AppUserModelID', appId)
await probe('SnoreToast default AppUserModelID', undefined)
