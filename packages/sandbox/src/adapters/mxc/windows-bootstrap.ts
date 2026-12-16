import fs from 'node:fs/promises'

import { SandboxError } from '../../errors'
import { absolutePath, contains } from '../../policy'
import type { SandboxPolicy } from '../../types'

import { commandLine, type ResolvedCommand } from './command'

/** PSEC 在启动时重写 TEMP/TMP，目录名称由 OS 决定。
 * 在同一原生隔离进程中初始化实际路径，再启动结构化目标命令。
 * 不通过 Shell 解释任意用户参数，不扩大文件或网络规则。
 */
const bootstrap = String.raw`
const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
try {
  const { root, executable, args, windowsVerbatimArguments } =
    JSON.parse(Buffer.from(process.argv[1], 'base64url').toString('utf8'))
  const within = (parent, child) => {
    const relative = path.relative(parent, child)
    return relative !== '' && relative !== '..' &&
      !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
  }
  const same = (a, b) => path.relative(a, b) === ''
  // PSEC 可能禁止读取盘符根目录。直接向系统查询已授权目录的真实路径，
  // 避免 Node 从盘符开始逐级 lstat，仍需核对私有根及每层子目录。
  const base = fs.realpathSync.native(root)
  if (!same(root, base) || fs.lstatSync(root).isSymbolicLink())
    throw Error('Private runtime directory changed')
  for (const key of ['TEMP', 'TMP']) {
    const target = process.env[key]
    if (!target || !path.isAbsolute(target) ||
        target.split(/[\\/]/).includes('..') || !within(base, target))
      throw Error(key + ' is outside the private runtime directory')
    let current = base
    for (const part of path.relative(base, target).split(path.sep)) {
      current = path.join(current, part)
      try {
        fs.mkdirSync(current)
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
      }
      const stat = fs.lstatSync(current)
      if (!stat.isDirectory() || stat.isSymbolicLink() ||
          !same(current, fs.realpathSync.native(current)))
        throw Error('Unsafe temporary directory: ' + key)
    }
  }
  const child = spawn(executable, args, {
    stdio: 'inherit',
    windowsHide: true,
    windowsVerbatimArguments: windowsVerbatimArguments === true,
    ...(windowsVerbatimArguments ? { argv0: '"' + executable + '"' } : {}),
  })
  child.once('error', (error) => {
    console.error('Sandbox command start failed:', error.message)
    process.exitCode = 1
  })
  child.once('exit', (code) => { process.exitCode = code ?? 1 })
} catch (error) {
  console.error('Sandbox temporary directory initialization failed:', error.message)
  process.exitCode = 1
}
`

/** 引导程序使用 Runtime 自身的真实 Node 可执行文件；必须已有读取授权。
 * 不允许由项目 PATH、用户环境变量或外部文件替换引导程序。
 */
export async function resolveBootstrapExecutable(policy: SandboxPolicy): Promise<string> {
  const executable = await fs.realpath(absolutePath(process.execPath))
  const rules = policy.filesystem.rules
  if (
    !rules.some((rule) => rule.access !== 'deny' && contains(rule.path, executable)) ||
    rules.some((rule) => rule.access === 'deny' && contains(rule.path, executable))
  )
    throw new SandboxError(
      'SANDBOX_UNSUPPORTED_POLICY',
      'Windows 自动运行目录需要 Runtime Node 程序的只读授权：' + executable,
    )
  return executable
}

/** 将请求私有根目录和已解析的目标命令编码为 Node 引导参数。 */
export function bootstrapArgs(root: string, target: ResolvedCommand): string[] {
  const payload = Buffer.from(
    JSON.stringify({
      root,
      executable: target.executable,
      args: target.args,
      windowsVerbatimArguments: target.windowsVerbatimArguments,
    }),
    'utf8',
  ).toString('base64url')
  return ['-e', bootstrap, '--', payload]
}

/** 使用已授权的 Node、私有根目录和目标命令生成 MXC 启动命令行。 */
export function bootstrapCommand(node: string, root: string, target: ResolvedCommand): string {
  return commandLine(node, bootstrapArgs(root, target), 'win32')
}
