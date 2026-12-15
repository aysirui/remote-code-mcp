import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { assertLocalAliases } from '../dist/adapters/mxc/filesystem.js'
import { discoverDefaultSharedPaths, sandbox } from '../dist/index.js'

test('标准共享依赖默认纳入策略，普通源码及无安装标记目录不自动放行', async () => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rcm-default-resources-')))
  const cwd = path.join(base, 'workspace')
  const pnpm = path.join(cwd, 'node_modules', '.pnpm')
  const python = path.join(cwd, '.venv', 'Lib', 'site-packages')
  // 分开创建两种虚拟环境，避免大小写不敏感的文件系统将 Lib 和 lib 合并。
  const unixPython = path.join(cwd, 'venv', 'lib', 'python3.12', 'site-packages')
  const fake = path.join(cwd, '.conda', 'Lib', 'site-packages')
  const outside = path.join(base, 'shared-data')
  try {
    for (const dir of [pnpm, python, unixPython, fake]) await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(outside, 'dependency')
    await fs.link(outside, path.join(pnpm, 'dependency'))
    await fs.link(outside, path.join(python, 'dependency'))
    await fs.writeFile(path.join(cwd, 'pnpm-lock.yaml'), 'lockfileVersion: 9')
    await fs.writeFile(path.join(cwd, 'node_modules', '.modules.yaml'), 'virtualStoreDir: .pnpm')
    await fs.writeFile(path.join(pnpm, 'lock.yaml'), 'lockfileVersion: 9')
    await fs.writeFile(path.join(cwd, '.venv', 'pyvenv.cfg'), 'version = 3.12')
    await fs.writeFile(path.join(cwd, 'venv', 'pyvenv.cfg'), 'version = 3.12')
    const expected = (
      await Promise.all([pnpm, python, unixPython].map((dir) => fs.realpath(dir)))
    ).sort((a, b) => a.localeCompare(b))
    assert.deepEqual(await discoverDefaultSharedPaths(cwd), expected)
    const policy = await sandbox.createPolicy({ cwd, includeTools: false })
    assert.deepEqual(
      policy.filesystem.rules
        .filter((rule) => rule.shared && rule.path.startsWith(cwd + path.sep))
        .map((rule) => rule.path),
      expected,
    )
    await assertLocalAliases(cwd, policy.filesystem.rules)
    await fs.link(outside, path.join(cwd, 'source'))
    await assert.rejects(assertLocalAliases(cwd, policy.filesystem.rules), {
      code: 'SANDBOX_UNSUPPORTED_POLICY',
    })
    await fs.unlink(path.join(cwd, 'source'))
    const disabled = await sandbox.createPolicy({
      cwd,
      includeTools: false,
      includeSharedResources: false,
    })
    assert.ok(
      !disabled.filesystem.rules.some(
        (rule) => rule.shared && rule.path.startsWith(cwd + path.sep),
      ),
    )
    const explicit = await sandbox.createPolicy({ cwd, includeTools: false, writePaths: [pnpm] })
    assert.ok(
      explicit.filesystem.rules.some((rule) => rule.path === pnpm && rule.access === 'write'),
    )
    assert.ok(!explicit.filesystem.rules.some((rule) => rule.path === pnpm && rule.shared))
    assert.ok(!(await discoverDefaultSharedPaths(cwd, [pnpm])).includes(pnpm))
    await fs.unlink(path.join(pnpm, 'lock.yaml'))
    assert.ok(!(await discoverDefaultSharedPaths(cwd)).includes(pnpm))
  } finally {
    await fs.rm(base, { recursive: true, force: true })
  }
})

test('默认共享资源不跟随外部目录联接或符号链接', async () => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rcm-resource-link-')))
  const cwd = path.join(base, 'workspace')
  const outside = path.join(base, 'external')
  try {
    await fs.mkdir(path.join(cwd, 'node_modules'), { recursive: true })
    await fs.mkdir(outside)
    await fs.writeFile(path.join(cwd, 'pnpm-lock.yaml'), 'lockfileVersion: 9')
    await fs.writeFile(path.join(cwd, 'node_modules', '.modules.yaml'), 'virtualStoreDir: .pnpm')
    await fs.writeFile(path.join(outside, 'lock.yaml'), 'lockfileVersion: 9')
    await fs.symlink(
      outside,
      path.join(cwd, 'node_modules', '.pnpm'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    assert.deepEqual(await discoverDefaultSharedPaths(cwd), [])
  } finally {
    await fs.rm(base, { recursive: true, force: true })
  }
})
