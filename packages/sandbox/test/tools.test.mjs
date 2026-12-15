import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { assertLocalAliases } from '../dist/adapters/mxc/filesystem.js'
import { discoverToolPaths, sandbox } from '../dist/index.js'

test('常用工具基于真实安装路径默认共享只读，缺失工具忽略，未知工具仅发现', async () => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rcm-tools-')))
  const cwd = path.join(base, 'workspace')
  const windows = process.platform === 'win32'
  const exe = (name) => (windows ? name + '.exe' : name)
  const installations = {
    node: windows ? ['node.exe', 'npm.cmd'] : ['bin/node', 'lib/node_modules/npm/bin/npm-cli.js'],
    git: windows
      ? ['cmd/git.exe', 'usr/bin/sh.exe']
      : ['bin/git', 'libexec/git-core/git-remote-http'],
    java: ['release', 'lib/modules', 'bin/' + exe('java'), 'bin/' + exe('javac')],
    python: windows ? ['python.exe', 'Lib/os.py'] : ['bin/python3', 'lib/python3/os.py'],
    maven: [windows ? 'bin/mvn.cmd' : 'bin/mvn', 'boot/launcher.jar', 'lib/core.jar'],
  }
  const original = process.env.PATH
  const originalJava = process.env.JAVA_HOME
  const originalMaven = process.env.MAVEN_HOME
  try {
    await fs.mkdir(cwd)
    const search = []
    for (const [name, markers] of Object.entries(installations)) {
      const root = path.join(base, name)
      for (const marker of markers) {
        const file = path.join(root, marker)
        await fs.mkdir(path.dirname(file), { recursive: true })
        await fs.writeFile(file, 'fixture', { mode: 0o755 })
      }
      // 不执行伪造工具；仅验证文件发现及默认规则。
      if (name !== 'java' && name !== 'maven') {
        const bin = name === 'git' && windows ? 'cmd' : windows ? '' : 'bin'
        search.push(path.join(root, bin))
      }
    }
    const other = path.join(base, 'other')
    await fs.mkdir(other)
    const custom = path.join(other, exe('custom-tool'))
    await fs.writeFile(custom, 'fixture', { mode: 0o755 })
    await fs.writeFile(path.join(other, 'documentation.txt'), 'not a tool')
    const protectedRoot = path.join(base, 'protected')
    await fs.mkdir(protectedRoot)
    await fs.writeFile(path.join(protectedRoot, exe('node')), 'fixture', { mode: 0o755 })
    process.env.PATH = [...search, other, protectedRoot, cwd, path.join(base, 'missing')].join(
      path.delimiter,
    )
    process.env.JAVA_HOME = path.join(base, 'java')
    process.env.MAVEN_HOME = path.join(base, 'maven')
    const protectedPaths = [protectedRoot]
    const candidates = await discoverToolPaths(cwd, { protectedPaths })
    const defaults = await sandbox.createPolicy({ cwd, protectedPaths })
    for (const name of Object.keys(installations)) {
      const root = path.join(base, name)
      assert.ok(
        candidates.some((item) => item.path === root && item.default && item.names.length),
        name,
      )
      assert.ok(
        defaults.filesystem.rules.some(
          (rule) => rule.path === root && rule.access === 'read' && rule.shared === true,
        ),
        name,
      )
    }
    assert.ok(candidates.some((item) => item.path === custom && !item.default))
    assert.ok(
      !defaults.filesystem.rules.some((rule) => rule.path === custom || rule.path === other),
    )
    assert.ok(!candidates.some((item) => item.path.startsWith(protectedRoot + path.sep)))
    assert.ok(
      !defaults.filesystem.rules.some((rule) => rule.path === base || rule.path === protectedRoot),
    )
    const disabled = await sandbox.createPolicy({ cwd, includeTools: false })
    assert.ok(!disabled.filesystem.rules.some((rule) => rule.path === path.join(base, 'node')))
    const explicit = await sandbox.createPolicy({
      cwd,
      protectedPaths,
      writePaths: [path.join(base, 'node')],
    })
    assert.ok(
      explicit.filesystem.rules.some(
        (rule) => rule.path === path.join(base, 'node') && rule.access === 'write',
      ),
    )
    assert.ok(
      !explicit.filesystem.rules.some(
        (rule) => rule.path === path.join(base, 'node') && rule.access === 'read',
      ),
    )
  } finally {
    for (const [key, value] of [
      ['PATH', original],
      ['JAVA_HOME', originalJava],
      ['MAVEN_HOME', originalMaven],
    ]) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await fs.rm(base, { recursive: true, force: true })
  }
})

test('常用工具的外部硬链接与普通资源统一处理，保护文件不可借共享工具访问', async () => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rcm-tool-links-')))
  const cwd = path.join(base, 'workspace')
  const bin = path.join(base, 'tools')
  const name = process.platform === 'win32' ? 'pip.exe' : 'pip'
  const tool = path.join(bin, name)
  const originalFile = path.join(base, 'shared-tool')
  const protectedRoot = path.join(base, 'protected')
  const protectedFile = path.join(protectedRoot, 'secret')
  const originalPath = process.env.PATH
  try {
    await fs.mkdir(cwd)
    await fs.mkdir(bin)
    await fs.mkdir(protectedRoot)
    await fs.writeFile(originalFile, 'fixture', { mode: 0o755 })
    await fs.link(originalFile, tool)
    process.env.PATH = bin
    const policy = await sandbox.createPolicy({ cwd, protectedPaths: [protectedRoot] })
    const rule = policy.filesystem.rules.find((item) => item.path === tool)
    assert.deepEqual(rule, { path: tool, access: 'read', shared: true })
    await assertLocalAliases(tool, policy.filesystem.rules)
    await assert.rejects(assertLocalAliases(tool, [{ path: tool, access: 'read' }]), {
      code: 'SANDBOX_UNSUPPORTED_POLICY',
    })
    // 同一个文件即使出现在默认工具路径，也不得暴露显式禁止的对象。
    await fs.link(originalFile, protectedFile)
    await assert.rejects(
      assertLocalAliases(tool, [
        ...policy.filesystem.rules,
        { path: protectedRoot, access: 'deny' },
      ]),
      { code: 'SANDBOX_UNSUPPORTED_POLICY', message: /硬链接指向显式禁止访问/ },
    )
    const writable = path.join(cwd, 'alias')
    await fs.link(originalFile, writable)
    await assert.rejects(assertLocalAliases(cwd, policy.filesystem.rules), {
      code: 'SANDBOX_UNSUPPORTED_POLICY',
    })
  } finally {
    if (originalPath === undefined) delete process.env.PATH
    else process.env.PATH = originalPath
    await fs.rm(base, { recursive: true, force: true })
  }
})
