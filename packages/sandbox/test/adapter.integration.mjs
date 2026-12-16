import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { sandbox } from '../dist/index.js'

import { progress } from './progress.mjs'

/** 本测试必须运行真实隔离后端，不允许因缺失环境而伪造成功。 */
test('MXC 真实文件、网络、环境、参数与进程树隔离', async () => {
  const step = progress('通用隔离')
  const detection = await sandbox.detect()
  assert.equal(detection.available, true, JSON.stringify(detection.issues))
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rcm-sandbox-contract-')))
  const work = path.join(base, 'work')
  const outside = path.join(base, 'outside')
  const denied = path.join(work, 'denied')
  const readonly = path.join(work, 'readonly')
  const marker = path.join(work, 'marker')
  const server = net.createServer((socket) => socket.end('host'))
  const oldSecret = process.env.RCM_SANDBOX_TEST_SECRET
  process.env.RCM_SANDBOX_TEST_SECRET = 'host-only-test-secret'
  try {
    await fs.mkdir(work)
    for (const file of [outside, denied, readonly]) await fs.writeFile(file, 'secret')
    const executable = await fs.realpath(process.execPath)
    const defaults = await sandbox.createPolicy({
      // 本组只运行 Node，避免每次启动都扫描与用例无关的本机 SDK。
      includeTools: false,
      includeSharedResources: false,
      cwd: work,
      network: 'deny',
      readPaths: [executable],
    })
    const policy = {
      ...defaults,
      filesystem: {
        ...defaults.filesystem,
        rules: [
          ...defaults.filesystem.rules,
          { path: denied, access: 'deny' },
          { path: readonly, access: 'read' },
          { path: outside, access: 'deny' },
        ],
      },
    }
    // 验证真实硬链接别名：外部链接必须拒绝，同权限内部链接可执行。
    step('检查硬链接与文件权限')
    const outsideAlias = path.join(work, 'outside-alias')
    await fs.link(outside, outsideAlias)
    assert.equal((await sandbox.detect(policy)).available, false)
    await fs.unlink(outsideAlias)
    const local = path.join(work, 'local')
    await fs.writeFile(local, 'local')
    await fs.link(local, path.join(work, 'local-alias'))
    const deniedAlias = path.join(work, 'denied-alias')
    await fs.link(denied, deniedAlias)
    assert.equal((await sandbox.detect(policy)).available, false)
    await fs.unlink(deniedAlias)
    const checked = await sandbox.detect(policy)
    assert.equal(checked.available, true, JSON.stringify(checked.issues))
    const run = (code, args = [], options = {}) =>
      sandbox.run({
        executable,
        args: ['-e', code, '--', ...args],
        cwd: work,
        policy,
        ...options,
      })
    const args = ['a b', "quote'and\x22", '$HOME;echo no', '', '你好', 'line\nbreak']
    step('验证参数、文件读写、环境变量和子进程隔离')
    const result = await run(
      `const fs=require('fs');const assert=require('assert/strict');const cp=require('child_process');const [outside,denied,readonly,marker]=process.argv.slice(1);assert.throws(()=>fs.readFileSync(outside));let deniedContent;try{deniedContent=fs.readFileSync(denied,'utf8')}catch(e){if(e.code===undefined)throw e}assert.notEqual(deniedContent,'secret');assert.equal(fs.readFileSync(readonly,'utf8'),'secret');assert.throws(()=>fs.writeFileSync(readonly,'bad'));assert.equal(process.env.RCM_SANDBOX_TEST_SECRET,undefined);fs.writeFileSync(marker,'ok');const child=cp.spawnSync(process.execPath,['-e','try{require("fs").readFileSync(process.argv[1]);process.exit(1)}catch{process.exit(0)}',outside]);assert.equal(child.status,0);console.log(JSON.stringify(process.argv.slice(5)))`,
      [outside, denied, readonly, marker, ...args],
    )
    assert.equal(result.exitCode, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), args)
    assert.equal(await fs.readFile(marker, 'utf8'), 'ok')
    assert.equal(await fs.readFile(readonly, 'utf8'), 'secret')
    await fs.rm(marker)
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    step('验证断网策略')
    const network = await run(
      `const s=require('net').connect(+process.argv[1],'127.0.0.1');s.on('connect',()=>process.exit(1));s.on('error',()=>process.exit(0));setTimeout(()=>process.exit(0),1000)`,
      [String(server.address().port)],
    )
    assert.equal(network.exitCode, 0, network.stderr)
    const readPaths = [executable]
    if (process.platform === 'win32') {
      for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
        if (!path.isAbsolute(dir)) continue
        const git = await fs.realpath(path.join(dir, 'git.exe')).catch(() => undefined)
        if (!git) continue
        let root = path.dirname(path.dirname(git))
        if (/^(mingw64|mingw32|ucrt64)$/i.test(path.basename(root))) root = path.dirname(root)
        readPaths.push(root)
        break
      }
    }
    step('验证联网时的宿主回环隔离')
    const online = await sandbox.createPolicy({ includeTools: false, cwd: work, readPaths })
    // macOS 子进程也使用系统 Git，避免从宿主 PATH 选中依赖未授权动态库的 Homebrew Git。
    if (process.platform === 'darwin') online.environment.set.PATH = '/usr/bin:/bin:/usr/sbin:/sbin'
    online.environment.set.GIT_TERMINAL_PROMPT = '0'
    online.environment.set.GIT_CONFIG_NOSYSTEM = '1'
    online.environment.set.GIT_PAGER = 'cat'
    const defaultSupport = await sandbox.detect(online)
    assert.equal(defaultSupport.available, true, JSON.stringify(defaultSupport.issues))
    // 网络打开时仍禁止 host loopback（含 Slirp 网关），不能靠代理环境变量模拟。
    const localNetwork = await run(
      `const net=require('net'); Promise.all((process.platform==='linux'?['127.0.0.1','10.0.2.2']:['127.0.0.1']).map(host=>new Promise(resolve=>{const s=net.connect(+process.argv[1],host);s.on('connect',()=>{s.destroy();resolve(false)});s.on('error',()=>resolve(true));s.setTimeout(1200,()=>{s.destroy();resolve(true)})}))).then(values=>process.exit(values.every(Boolean)?0:1))`,
      [String(server.address().port)],
      { policy: online },
    )
    assert.equal(localNetwork.exitCode, 0, localNetwork.stderr)
    // 使用真实 Git 访问公开远程仓库，只读，不对外部仓库产生修改。
    step('Git 远程只读查询 · github.com/microsoft/mxc · 超时 60 秒')
    const remote = await sandbox.run({
      executable: 'git',
      args: ['ls-remote', '--exit-code', 'https://github.com/microsoft/mxc.git', 'HEAD'],
      cwd: work,
      policy: online,
      timeoutMs: 60_000,
    })
    assert.equal(remote.exitCode, 0, remote.stderr)
    assert.match(remote.stdout, /^[0-9a-f]{40,64}\s+HEAD/m)
    // 本地受控 bare 仓库验证 commit/push，不需要使用用户的远程仓库凭据。
    step('Git 本地初始化、提交与推送')
    // 在同一沙箱内按顺序运行固定 Git 命令，避免重复扫描 Git 安装目录并创建原生环境。
    const commands = [
      ['init', '-b', 'main'],
      ['init', '--bare', '-b', 'main', 'remote.git'],
      [
        '-c',
        'user.name=RCM Test',
        '-c',
        'user.email=rcm@example.invalid',
        'commit',
        '--allow-empty',
        '-m',
        'contract test',
      ],
      // Git for Windows 对本地路径会经 MSYS sh.exe 启动接收端，受限环境下可能在握手前退出。
      // 仅本次测试命令允许固定的 ext 地址，直接启动 Git 接收端，不继承外部仓库地址。
      process.platform === 'win32'
        ? [
            '-c',
            'protocol.ext.allow=user',
            'push',
            'ext::git receive-pack ./remote.git',
            'HEAD:refs/heads/main',
          ]
        : ['push', './remote.git', 'HEAD:refs/heads/main'],
    ]
    // Windows CI 的临时目录可能归管理员组所有。仅让本次 Git 及接收端信任这两个临时仓库。
    if (process.platform === 'win32') {
      const repos = [work, path.join(work, 'remote.git')]
      const entries = repos.map(
        (repo) => 'directory = ' + JSON.stringify(repo.replaceAll('\\', '/')),
      )
      await fs.writeFile(path.join(work, 'test.gitconfig'), ['[safe]', ...entries, ''].join('\n'))
    }
    const git = await run(
      `const { execFileSync } = require('node:child_process')
       if (process.platform === 'win32') process.env.GIT_CONFIG_GLOBAL = require('node:path').resolve('test.gitconfig')
       for (const args of JSON.parse(process.argv[1])) execFileSync('git', args, { stdio: 'inherit' })`,
      [JSON.stringify(commands)],
      { policy: online },
    )
    assert.equal(git.exitCode, 0, git.stderr)
    step('验证非零退出码和输出截断')
    const capped = await run('process.stdout.write("x".repeat(10000));process.exitCode=7', [], {
      maxOutputBytes: 100,
    })
    assert.equal(capped.exitCode, 7)
    assert.equal(capped.reason, 'exit')
    assert.equal(capped.truncated, true)
    assert.equal(Buffer.byteLength(capped.stdout), 100)
    const delayed = `const cp=require('child_process');cp.spawn(process.execPath,['-e','setTimeout(()=>require("fs").writeFileSync(process.argv[1],"escaped"),1500)',process.argv[1]],{stdio:'ignore'}).unref();setInterval(()=>{},1000)`
    step('验证超时终止进程树')
    const timeout = await run(delayed, [marker], { timeoutMs: 300 })
    assert.equal(timeout.reason, 'timeout')
    await new Promise((resolve) => setTimeout(resolve, 1700))
    await assert.rejects(fs.access(marker), { code: 'ENOENT' })
    step('验证手动取消与进程树清理')
    const controller = new AbortController()
    const child = await sandbox.spawn({
      executable,
      args: ['-e', delayed, '--', marker],
      cwd: work,
      policy,
      signal: controller.signal,
    })
    controller.abort()
    try {
      assert.equal((await child.wait()).reason, 'cancelled')
    } finally {
      await child.dispose()
    }
    await new Promise((resolve) => setTimeout(resolve, 1700))
    await assert.rejects(fs.access(marker), { code: 'ENOENT' })
  } finally {
    if (oldSecret === undefined) delete process.env.RCM_SANDBOX_TEST_SECRET
    else process.env.RCM_SANDBOX_TEST_SECRET = oldSecret
    if (server.listening) await new Promise((resolve) => server.close(resolve))
    await fs.rm(base, { recursive: true, force: true })
  }
})

/** 真实共享资源可读，但不得通过写入、替换或别名改变外部原始文件。 */
test('MXC 共享只读资源原生隔离', async () => {
  const step = progress('共享只读')
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rcm-shared-contract-')))
  const cwd = path.join(base, 'work')
  const store = path.join(cwd, 'assets')
  const outside = path.join(base, 'external.txt')
  const file = path.join(store, 'dependency.txt')
  const denied = path.join(base, 'private.txt')
  const deniedAlias = path.join(store, 'private-alias.txt')
  const marker = path.join(cwd, 'marker.txt')
  try {
    await fs.mkdir(store, { recursive: true })
    await fs.writeFile(outside, 'shared-original')
    await fs.writeFile(denied, 'private')
    await fs.link(outside, file)
    const defaults = await sandbox.createPolicy({
      includeTools: false,
      cwd,
      network: 'deny',
      readPaths: [process.execPath],
    })
    const policy = {
      ...defaults,
      filesystem: {
        ...defaults.filesystem,
        rules: [
          ...defaults.filesystem.rules,
          { path: store, access: 'read', shared: true },
          { path: denied, access: 'deny' },
        ],
      },
    }
    step('验证拒绝规则与共享硬链接')
    await fs.link(denied, deniedAlias)
    assert.equal((await sandbox.detect(policy)).available, false)
    await fs.unlink(deniedAlias)
    const detection = await sandbox.detect(policy)
    assert.equal(detection.available, true, JSON.stringify(detection.issues))
    step('验证共享内容可读且不可覆盖或删除')
    const result = await sandbox.run({
      executable: process.execPath,
      args: [
        '-e',
        'const f=require("fs"),a=require("assert/strict");const [file,marker]=process.argv.slice(1);a.equal(f.readFileSync(file,"utf8"),"shared-original");a.throws(()=>f.writeFileSync(file,"bad"));a.throws(()=>f.unlinkSync(file));f.writeFileSync(marker,"ok");',
        '--',
        file,
        marker,
      ],
      cwd,
      policy,
      timeoutMs: 10000,
    })
    assert.equal(result.exitCode, 0, JSON.stringify(result))
    assert.equal(await fs.readFile(marker, 'utf8'), 'ok')
    assert.equal(await fs.readFile(file, 'utf8'), 'shared-original')
    assert.equal(await fs.readFile(outside, 'utf8'), 'shared-original')
  } finally {
    await fs.rm(base, { recursive: true, force: true })
  }
})
