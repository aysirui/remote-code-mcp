import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'

import { resolveCommand } from '../dist/adapters/mxc/command.js'
import {
  bootstrapArgs,
  resolveBootstrapExecutable,
} from '../dist/adapters/mxc/windows-bootstrap.js'

test('Windows 运行目录引导程序需要显式 Node 授权', async () => {
  const executable = await fs.realpath(process.execPath)
  await assert.rejects(resolveBootstrapExecutable({ filesystem: { rules: [] } }), {
    code: 'SANDBOX_UNSUPPORTED_POLICY',
  })
  assert.equal(
    await resolveBootstrapExecutable({
      filesystem: { rules: [{ path: executable, access: 'read' }] },
    }),
    executable,
  )
})

test(
  '引导程序初始化缺失的 TEMP/TMP，保留原始参数、输出及退出码',
  { skip: process.platform !== 'win32' },
  async () => {
    const base = await fs.realpath(await fs.mkdtemp(path.join(process.cwd(), '.rcm-bootstrap-')))
    try {
      const temp = path.join(base, 'profile', 'Packages', 'fixture', 'AC', 'Temp')
      const values = ['a b', '"quote"', 'a&b', '%PATH%', '', '你好', 'trailing\\']
      const args = [
        '-e',
        'require("node:fs").writeFileSync(require("node:path").join(require("node:os").tmpdir(),"probe"),"ok");console.log(JSON.stringify(process.argv.slice(1)));process.exitCode=23',
        '--',
        ...values,
      ]
      const result = spawnSync(
        process.execPath,
        bootstrapArgs(base, {
          executable: process.execPath,
          args,
          command: '',
        }),
        { env: { ...process.env, TEMP: temp, TMP: temp }, encoding: 'utf8' },
      )
      assert.equal(result.status, 23, result.stderr)
      assert.deepEqual(JSON.parse(result.stdout.trim()), values)
      assert.equal(await fs.readFile(path.join(temp, 'probe'), 'utf8'), 'ok')
    } finally {
      await fs.rm(base, { recursive: true, force: true })
    }
  },
)

test(
  '引导程序拒绝请求私有目录以外的 TEMP，不启动目标命令',
  { skip: process.platform !== 'win32' },
  async () => {
    const base = await fs.realpath(
      await fs.mkdtemp(path.join(process.cwd(), '.rcm-bootstrap-deny-')),
    )
    try {
      const root = path.join(base, 'private')
      const outside = path.join(base, 'outside')
      await fs.mkdir(root)
      const result = spawnSync(
        process.execPath,
        bootstrapArgs(root, {
          executable: process.execPath,
          args: ['-e', 'console.log("SHOULD_NOT_RUN")'],
          command: '',
        }),
        { env: { ...process.env, TEMP: outside, TMP: outside }, encoding: 'utf8' },
      )
      assert.equal(result.status, 1, result.stderr)
      assert.match(result.stderr, /outside the private runtime directory/)
      assert.doesNotMatch(result.stdout, /SHOULD_NOT_RUN/)
      await assert.rejects(fs.stat(outside), { code: 'ENOENT' })
    } finally {
      await fs.rm(base, { recursive: true, force: true })
    }
  },
)

test(
  '引导程序保留 Windows 批处理参数及退出码',
  { skip: process.platform !== 'win32' },
  async () => {
    const base = await fs.realpath(
      await fs.mkdtemp(path.join(process.cwd(), '.rcm-bootstrap-batch-')),
    )
    try {
      const script = path.join(base, 'tool with spaces.cmd')
      await fs.writeFile(script, '@echo off\r\necho ARG=[%~1]\r\nexit /b 17\r\n')
      const system = path.join(process.env.SystemRoot, 'System32')
      const target = await resolveCommand(script, ['hello world'], {}, () => true, system)
      const temp = path.join(base, 'temp')
      const result = spawnSync(process.execPath, bootstrapArgs(base, target), {
        env: { ...process.env, TEMP: temp, TMP: temp },
        encoding: 'utf8',
      })
      assert.equal(result.status, 17, result.stderr)
      assert.match(result.stdout, /ARG=\[hello world\]/)
    } finally {
      await fs.rm(base, { recursive: true, force: true })
    }
  },
)
