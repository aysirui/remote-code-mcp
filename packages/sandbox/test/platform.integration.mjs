import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { sandbox } from '../dist/index.js'

// 当前明确不支持严格隔离的平台也需要真实执行 API 契约测试，不能以普通子进程代替。
test(
  'Windows/macOS 拒绝严格默认拒绝契约且不回退宿主',
  {
    skip: process.platform === 'linux' && 'Linux 支持严格系统基线契约',
  },
  async () => {
    assert.ok(['win32', 'darwin'].includes(process.platform), '未知平台需明确声明验收契约')
    const cwd = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'rcm-sandbox-unavailable-')),
    )
    const marker = path.join(cwd, 'host-execution-marker')
    try {
      // strict 禁止共享规则。显式只读授权 Node，避免 Windows 自动添加共享引导程序，
      // 确保策略通过参数校验后由原生后端判定是否支持严格隔离。
      const native = await sandbox.createPolicy({
        cwd,
        network: 'deny',
        includeTools: false,
        includeSharedResources: false,
        readPaths: [process.execPath],
      })
      const policy = { ...native, filesystem: { ...native.filesystem, baseline: 'strict' } }
      assert.equal((await sandbox.detect()).available, true)
      for (const detection of [await sandbox.detect(policy)]) {
        assert.equal(detection.available, false)
        assert.equal(detection.platform, process.platform)
        assert.equal(detection.capabilities.filesystem.defaultDeny, false)
        assert.equal(
          detection.capabilities.process.streaming,
          true,
          JSON.stringify(detection.issues),
        )
        assert.ok(
          detection.issues.some(
            (issue) => issue.code === 'SANDBOX_UNSUPPORTED_POLICY' && issue.message,
          ),
        )
      }
      const options = {
        executable: process.execPath,
        args: [
          '-e',
          'require("node:fs").writeFileSync(process.argv[1], "host process ran")',
          marker,
        ],
        cwd,
        policy,
        timeoutMs: 5000,
      }
      await assert.rejects(sandbox.run(options), { code: 'SANDBOX_UNSUPPORTED_POLICY' })
      await assert.rejects(
        async () => {
          const child = await sandbox.spawn(options)
          try {
            await child.wait()
          } finally {
            await child.dispose()
          }
        },
        { code: 'SANDBOX_UNSUPPORTED_POLICY' },
      )
      await assert.rejects(fs.access(marker), { code: 'ENOENT' })
    } finally {
      await fs.rm(cwd, { recursive: true, force: true })
    }
  },
)

test('Windows MXC 原生系统命令及工作区隔离', { skip: process.platform !== 'win32' }, async () => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rcm-mxc-win-')))
  try {
    const cwd = path.join(base, 'work')
    await fs.mkdir(cwd)
    const denied = path.join(cwd, 'denied.txt')
    const outside = path.join(base, 'outside.txt')
    const readonly = path.join(cwd, 'readonly.txt')
    const marker = path.join(cwd, 'marker.txt')
    await Promise.all([
      fs.writeFile(denied, 'private'),
      fs.writeFile(outside, 'private'),
      fs.writeFile(readonly, 'original'),
    ])
    const executable = await fs.realpath(path.join(process.env.SystemRoot, 'System32', 'cmd.exe'))
    const defaults = await sandbox.createPolicy({
      includeTools: false,
      cwd,
      network: 'deny',
    })
    // 原生 ACL 不是全局默认拒绝，因此明确保护测试文件。
    const policy = {
      ...defaults,
      filesystem: {
        ...defaults.filesystem,
        rules: [
          ...defaults.filesystem.rules,
          { path: denied, access: 'deny' },
          { path: outside, access: 'deny' },
          { path: readonly, access: 'read' },
        ],
      },
    }
    const detected = await sandbox.detect(policy)
    assert.equal(detected.available, true, JSON.stringify(detected.issues))
    const run = (command) =>
      sandbox.run({ executable, args: ['/d', '/s', '/c', command], cwd, policy, timeoutMs: 10000 })
    const hello = await run('echo MXC_OK')
    assert.equal(hello.exitCode, 0, JSON.stringify(hello))
    assert.match(hello.stdout, /MXC_OK/)
    const write = await run('echo marker>marker.txt')
    assert.equal(write.exitCode, 0, JSON.stringify(write))
    assert.match(await fs.readFile(marker, 'utf8'), /marker/)
    const read = await run('type readonly.txt')
    assert.equal(read.exitCode, 0, JSON.stringify(read))
    assert.match(read.stdout, /original/)
    for (const command of [
      'type denied.txt',
      'type ..\\outside.txt',
      'echo overwritten>readonly.txt',
      'echo overwritten>..\\outside.txt',
    ]) {
      const deniedResult = await run(command)
      assert.notEqual(deniedResult.exitCode, 0, JSON.stringify(deniedResult))
    }
    assert.equal(await fs.readFile(readonly, 'utf8'), 'original')
    assert.equal(await fs.readFile(outside, 'utf8'), 'private')
  } finally {
    await fs.rm(base, { recursive: true, force: true })
  }
})

test(
  'Windows MXC 共享资源原生只读权限（系统程序）',
  { skip: process.platform !== 'win32' },
  async () => {
    const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rcm-mxc-shared-win-')))
    try {
      const cwd = path.join(base, 'work')
      const store = path.join(cwd, 'assets')
      const allowedOutput = path.join(cwd, 'output.txt')
      const outside = path.join(base, 'external.txt')
      const shared = path.join(store, 'shared.txt')
      await fs.mkdir(store, { recursive: true })
      await fs.writeFile(outside, 'shared-original')
      await fs.link(outside, shared)
      await fs.symlink(store, path.join(cwd, 'deps'), 'junction')
      const defaults = await sandbox.createPolicy({ includeTools: false, cwd, network: 'deny' })
      const policy = {
        ...defaults,
        filesystem: {
          ...defaults.filesystem,
          rules: [...defaults.filesystem.rules, { path: store, access: 'read', shared: true }],
        },
      }
      const run = (command) =>
        sandbox.run({
          executable: path.join(process.env.SystemRoot, 'System32', 'cmd.exe'),
          args: ['/d', '/s', '/c', command],
          cwd,
          policy,
          timeoutMs: 10000,
        })
      const read = await run('type assets\\shared.txt')
      assert.equal(read.exitCode, 0, JSON.stringify(read))
      assert.match(read.stdout, /shared-original/)
      const linkedRead = await run('type deps\\shared.txt')
      assert.equal(linkedRead.exitCode, 0, JSON.stringify(linkedRead))
      assert.match(linkedRead.stdout, /shared-original/)
      // 同一原生工具必须能够写入普通工作区，避免把程序自身故障误判为只读生效。
      const write = await run('echo new-content>output.txt')
      assert.equal(write.exitCode, 0, JSON.stringify(write))
      assert.match(await fs.readFile(allowedOutput, 'utf8'), /new-content/)
      const restricted = await run('echo overwritten>assets\\shared.txt')
      assert.notEqual(restricted.exitCode, 0, JSON.stringify(restricted))
      const linkedWrite = await run('echo overwritten>deps\\shared.txt')
      assert.notEqual(linkedWrite.exitCode, 0, JSON.stringify(linkedWrite))
      const hardlink = await run('mklink /H new-alias.txt assets\\shared.txt')
      if (hardlink.exitCode === 0) {
        const aliasWrite = await run('echo overwritten>new-alias.txt')
        assert.notEqual(aliasWrite.exitCode, 0, JSON.stringify(aliasWrite))
      }
      assert.equal(await fs.readFile(shared, 'utf8'), 'shared-original')
      assert.equal(await fs.readFile(outside, 'utf8'), 'shared-original')
    } finally {
      await fs.rm(base, { recursive: true, force: true })
    }
  },
)

test(
  'Windows MXC 批处理启动器在原生沙箱中执行并保留参数',
  { skip: process.platform !== 'win32' },
  async () => {
    const cwd = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rcm-batch-')))
    try {
      const script = path.join(cwd, 'tool with space.cmd')
      const bat = path.join(cwd, 'tool.bat')
      const body = '@echo off\r\necho ARG1=[%~1]\r\necho ARG2=[%~2]\r\nexit /b 0\r\n'
      await fs.writeFile(script, body)
      await fs.writeFile(bat, body)
      const policy = await sandbox.createPolicy({
        cwd,
        network: 'deny',
        includeTools: false,
        includeSharedResources: false,
      })
      for (const executable of [script, bat]) {
        const result = await sandbox.run({
          executable,
          args: ['hello world', 'second'],
          cwd,
          policy,
        })
        assert.equal(result.exitCode, 0, JSON.stringify(result))
        assert.match(result.stdout, /ARG1=\[hello world\]/)
        assert.match(result.stdout, /ARG2=\[second\]/)
      }
      await assert.rejects(sandbox.run({ executable: script, args: ['a&b'], cwd, policy }), {
        code: 'SANDBOX_INVALID_COMMAND',
      })
      const restricted = {
        ...policy,
        filesystem: {
          ...policy.filesystem,
          rules: [...policy.filesystem.rules, { path: script, access: 'deny' }],
        },
      }
      await assert.rejects(sandbox.run({ executable: script, cwd, policy: restricted }), {
        code: 'SANDBOX_INVALID_COMMAND',
      })
    } finally {
      await fs.rm(cwd, { recursive: true, force: true })
    }
  },
)

test(
  'Windows/macOS 原生进程使用请求私有临时目录并在退出后释放',
  { skip: !['win32', 'darwin'].includes(process.platform) },
  async () => {
    const hostTemp = await fs.realpath(os.tmpdir())
    const cwd = await fs.realpath(await fs.mkdtemp(path.join(hostTemp, 'rcm-managed-contract-')))
    try {
      const executable = await fs.realpath(process.execPath)
      const policy = await sandbox.createPolicy({
        cwd,
        network: 'deny',
        includeTools: false,
        includeSharedResources: false,
        readPaths: [executable],
      })
      const script = [
        "const fs = require('node:fs'), os = require('node:os'), path = require('node:path')",
        'const temp = os.tmpdir()',
        "fs.writeFileSync(path.join(temp, 'rcm-probe.txt'), 'ok')",
        'console.log(JSON.stringify({ temp, home: os.homedir() }))',
      ].join(';')
      const result = await sandbox.run({ executable, args: ['-e', script], cwd, policy })
      assert.equal(result.exitCode, 0, JSON.stringify(result))
      const { temp, home } = JSON.parse(result.stdout.trim())
      const relative = path.relative(hostTemp, temp)
      assert.match(relative.split(path.sep)[0], /^rcm-sandbox-/)
      assert.equal(path.relative(hostTemp, home).split(path.sep)[0], relative.split(path.sep)[0])
      const owned = path.join(hostTemp, relative.split(path.sep)[0])
      await assert.rejects(fs.stat(owned), { code: 'ENOENT' })
      assert.deepEqual(await fs.readdir(cwd), [])
    } finally {
      await fs.rm(cwd, { recursive: true, force: true })
    }
  },
)
