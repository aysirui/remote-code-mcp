import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'

import {
  batchCommandLine,
  resolveCommand,
  resolveExecutable,
  windowsExtensions,
} from '../dist/adapters/mxc/command.js'

test('Windows PATHEXT 仅保留支持类型及原顺序', () => {
  assert.deepEqual(windowsExtensions('.CMD;.PS1;.EXE;.cmd;.BAT;.VBS;.COM'), [
    '.cmd',
    '.exe',
    '.bat',
    '.com',
  ])
  assert.deepEqual(windowsExtensions(''), [])
})

test('批处理固定引号边界，拒绝可能被重新解释的参数', () => {
  const interpreter = 'C:\\Windows\\System32\\cmd.exe'
  const script = 'C:\\Program Files\\tool\\tool.cmd'
  assert.equal(
    batchCommandLine(interpreter, script, ['--version']),
    '"C:\\Windows\\System32\\cmd.exe" /d /v:off /s /c ""C:\\Program Files\\tool\\tool.cmd" --version"',
  )
  assert.match(
    batchCommandLine(interpreter, script, ['a b', '', '--flag=value']),
    /"a b" "" "--flag=value""$/,
  )
  for (const value of [
    'a&b',
    'a|b',
    '%PATH%',
    '!A!',
    '"',
    '^',
    'a>b',
    'a<b',
    '(a)',
    'a\nb',
    'a\0b',
    'a b\\',
  ]) {
    assert.throws(() => batchCommandLine(interpreter, script, [value]), {
      code: 'SANDBOX_INVALID_COMMAND',
    })
  }
})

test(
  'Windows 解析批处理及程序，解释器和入口分别授权',
  { skip: process.platform !== 'win32' },
  async () => {
    const base = await fs.realpath(await fs.mkdtemp(path.join(process.cwd(), '.rcm-command-')))
    const bin = path.join(base, 'tools')
    const system = path.join(base, 'system')
    const script = path.join(bin, 'tool.cmd')
    const executable = path.join(bin, 'tool.exe')
    const interpreter = path.join(system, 'cmd.exe')
    try {
      await fs.mkdir(bin)
      await fs.mkdir(system)
      for (const file of [script, executable, interpreter]) await fs.writeFile(file, 'fixture')
      const allow = (value) => [script, executable, interpreter].includes(value)
      assert.equal(await resolveExecutable('tool', bin, allow, '.CMD;.EXE'), script)
      assert.equal(await resolveExecutable('tool', bin, allow, '.EXE;.CMD'), executable)
      const env = { PATH: bin, PATHEXT: '.CMD;.EXE' }
      assert.equal(
        (await resolveCommand('tool', ['--version'], env, allow, system)).command,
        batchCommandLine(interpreter, script, ['--version']),
      )
      await assert.rejects(
        resolveCommand(script, [], env, (value) => value === script, system),
        {
          code: 'SANDBOX_INVALID_COMMAND',
        },
      )
      await assert.rejects(
        resolveCommand(script, [], env, (value) => value === interpreter, system),
        {
          code: 'SANDBOX_INVALID_COMMAND',
        },
      )
      await assert.rejects(
        resolveCommand(script, [], env, allow, system, (value) => value === script),
        {
          code: 'SANDBOX_INVALID_COMMAND',
        },
      )
    } finally {
      await fs.rm(base, { recursive: true, force: true })
    }
  },
)
