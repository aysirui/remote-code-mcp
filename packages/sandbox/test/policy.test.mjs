import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { assertLocalAliases, assertLocalGrant } from '../dist/adapters/mxc/filesystem.js'
import { commandLine } from '../dist/adapters/mxc/index.js'
import { nativeFailure } from '../dist/adapters/mxc/sdk.js'
import { discoverSharedPaths, discoverToolPaths, sandbox, validatePolicy } from '../dist/index.js'
import { buildEnvironment } from '../dist/policy.js'

const root = path.resolve('workspace')
const policy = (rules = []) => ({ filesystem: { rules } })
test('规则不依赖数组顺序，拒绝同路径冲突和 deny 下级授权', () => {
  const a = { path: root, access: 'write' }
  const b = { path: path.join(root, 'private'), access: 'deny' }
  assert.deepEqual(validatePolicy(policy([a, b])), validatePolicy(policy([b, a])))
  assert.throws(() => validatePolicy(policy([a, { ...a, access: 'read' }])), {
    code: 'SANDBOX_INVALID_POLICY',
  })
  assert.throws(
    () => validatePolicy(policy([b, { path: path.join(b.path, 'a'), access: 'read' }])),
    { code: 'SANDBOX_INVALID_POLICY' },
  )
  assert.throws(
    () =>
      validatePolicy(
        policy([
          { path: root, access: 'read' },
          { path: b.path, access: 'write' },
        ]),
      ),
    { code: 'SANDBOX_INVALID_POLICY' },
  )
})
test('未知能力、相对路径及凭据重新授权必须失败', () => {
  assert.throws(() => validatePolicy({ ...policy(), unknown: true }), {
    code: 'SANDBOX_INVALID_POLICY',
  })
  assert.throws(() => validatePolicy(policy([{ path: 'relative', access: 'read' }])), {
    code: 'SANDBOX_INVALID_POLICY',
  })
  assert.throws(() => validatePolicy({ ...policy(), resources: { cpuCount: 1 } }), {
    code: 'SANDBOX_UNSUPPORTED_POLICY',
  })
  assert.throws(() => buildEnvironment({ include: ['RCM_DEVICE_TOKEN'] }), {
    code: 'SANDBOX_INVALID_POLICY',
  })
  assert.throws(() => buildEnvironment({ set: { API_KEY: 'secret' } }), {
    code: 'SANDBOX_INVALID_POLICY',
  })
  assert.deepEqual({ ...buildEnvironment({ inherit: 'none', set: { CI: '1' } }) }, { CI: '1' })
})
test('参数保持独立，不解释 shell 元字符', () => {
  assert.equal(
    commandLine('cmd.exe', ['/d', '/s', '/c', 'echo MXC_OK'], 'win32'),
    '"cmd.exe" /d /s /c "echo MXC_OK"',
  )
  assert.equal(
    commandLine('/bin/echo', ['', 'a b', "a'b", '$HOME', ';'], 'linux'),
    "exec '/bin/echo' '' 'a b' 'a'\"'\"'b' '$HOME' ';'",
  )
  assert.throws(() => commandLine('node', ['\0']), { code: 'SANDBOX_INVALID_COMMAND' })
})
test('取消及不可用环境禁止降级到宿主执行', async () => {
  const signal = AbortSignal.abort()
  const options = { executable: process.execPath, cwd: process.cwd(), policy: policy(), signal }
  await assert.rejects(sandbox.run(options), { code: 'SANDBOX_CANCELLED' })
  const result = await sandbox.detect({
    ...policy(),
    network: { hostLoopback: 'allow', ingress: 'deny' },
  })
  assert.equal(result.available, false)
  assert.ok(result.issues.length)
  await assert.rejects(
    sandbox.run({
      ...options,
      signal: undefined,
      policy: { ...policy(), network: { hostLoopback: 'allow', ingress: 'deny' } },
    }),
    { name: 'SandboxError' },
  )
})

test('默认策略无需探测 SDK，项目读写与远程出站独立授权', async () => {
  const cwd = process.cwd()
  const a = await sandbox.createPolicy({ cwd })
  const b = await sandbox.createPolicy({ cwd, network: 'deny' })
  assert.ok(a.filesystem.rules.some((rule) => rule.access === 'write' && rule.path === cwd))
  assert.deepEqual(a.network, {
    egress: 'allow',
    ingress: 'deny',
    hostLoopback: 'deny',
    hostDns: 'allow',
  })
  assert.equal(b.network.egress, 'deny')
  assert.equal(b.network.hostDns, 'deny')
  assert.equal(a.filesystem.baseline, 'native')
  assert.equal(a.network.egress, 'allow')
  assert.equal(a.environment.set.GIT_TERMINAL_PROMPT, undefined)
  assert.equal(a.environment.set.LOCALAPPDATA, undefined)
  assert.ok(!a.environment.include?.includes('SSH_AUTH_SOCK'))
})

test(
  'Windows 目录联接：允许同权限树内失效链接，拒绝跨权限或无法证明安全的目标',
  { skip: process.platform !== 'win32' },
  async () => {
    const base = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'rcm-sandbox-junction-')),
    )
    const root = path.join(base, 'work')
    const privateDir = path.join(root, 'private')
    const outside = path.join(base, 'outside')
    const link = path.join(root, 'link')
    const bridge = path.join(root, 'bridge')
    const rules = [
      { path: root, access: 'write' },
      { path: privateDir, access: 'deny' },
    ]
    try {
      await fs.mkdir(privateDir, { recursive: true })
      await fs.mkdir(outside)
      const check = () => assertLocalGrant(root, rules)
      const expectRejection = () =>
        assert.rejects(check(), {
          code: 'SANDBOX_UNSUPPORTED_POLICY',
          message: /重解析点.*link/,
        })
      await fs.symlink(path.join(root, 'removed', 'package'), link, 'junction')
      await check()
      await fs.unlink(link)
      await fs.symlink(privateDir, link, 'junction')
      await expectRejection()
      await fs.unlink(link)
      await fs.symlink(outside, link, 'junction')
      await expectRejection()
      await fs.unlink(link)
      await fs.symlink(path.join(outside, 'missing'), link, 'junction')
      await expectRejection()
      await fs.unlink(link)
      await fs.symlink(path.join(root, 'missing-bridge'), bridge, 'junction')
      await fs.symlink(path.join(bridge, 'missing'), link, 'junction')
      await expectRejection()
      await fs.unlink(link)
      await fs.unlink(bridge)
      await check()
    } finally {
      await fs.rm(base, { recursive: true, force: true })
    }
  },
)

test(
  'Windows 硬链接：允许同一权限树内部链接，拒绝共享到其他项目的文件并指出路径',
  { skip: process.platform !== 'win32' },
  async () => {
    const base = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'rcm-sandbox-hardlink-')),
    )
    const root = path.join(base, 'work')
    const file = path.join(root, 'dependency.js')
    const alias = path.join(root, 'alias.js')
    const outside = path.join(base, 'shared.js')
    const rules = [{ path: root, access: 'write' }]
    try {
      await fs.mkdir(root)
      await fs.writeFile(file, 'dependency')
      await fs.link(file, alias)
      await assertLocalGrant(root, rules)
      await fs.link(file, outside)
      await assert.rejects(assertLocalGrant(root, rules), {
        code: 'SANDBOX_UNSUPPORTED_POLICY',
        message: /授权目录外的硬链接：.*(?:dependency|alias)\.js.*共享只读/,
      })
      await fs.unlink(outside)
      await assert.rejects(assertLocalGrant(root, [...rules, { path: file, access: 'deny' }]), {
        code: 'SANDBOX_UNSUPPORTED_POLICY',
        message: /硬链接别名跨越不同权限规则/,
      })
      await assertLocalGrant(root, rules)
    } finally {
      await fs.rm(base, { recursive: true, force: true })
    }
  },
)

test('MXC 原生能力检测失败保留底层错误原因，不误报为可用', () => {
  const cause = new Error('Cannot find the native Koffi module; did you bundle it correctly?')
  const error = nativeFailure('无法确认 Windows 原生隔离能力', cause)
  assert.equal(error.code, 'SANDBOX_UNAVAILABLE')
  assert.equal(error.cause, cause)
  assert.match(error.message, /Cannot find the native Koffi module/)
  assert.match(error.message, /重新安装项目依赖/)
  const other = nativeFailure(
    'MXC 环境检测失败',
    new Error('native backend discovery returned malformed JSON'),
  )
  assert.match(other.message, /malformed JSON/)
  assert.doesNotMatch(other.message, /重新安装项目依赖/)
})

test('共享资源必须是显式 native 只读规则，严格模式和可写规则不允许例外', () => {
  const shared = { path: path.join(root, 'assets'), access: 'read', shared: true }
  const input = {
    filesystem: { baseline: 'native', rules: [{ path: root, access: 'write' }, shared] },
  }
  assert.deepEqual(
    validatePolicy(input).filesystem.rules.find((rule) => rule.shared),
    shared,
  )
  assert.throws(() => validatePolicy({ filesystem: { ...input.filesystem, baseline: 'strict' } }), {
    code: 'SANDBOX_INVALID_POLICY',
  })
  assert.throws(
    () =>
      validatePolicy({
        filesystem: { baseline: 'native', rules: [{ ...shared, access: 'write' }] },
      }),
    { code: 'SANDBOX_INVALID_POLICY' },
  )
  assert.throws(
    () =>
      validatePolicy({
        filesystem: { baseline: 'native', rules: [shared, { path: shared.path, access: 'read' }] },
      }),
    { code: 'SANDBOX_INVALID_POLICY' },
  )
})

test('通用共享资源发现：实际外部链接、内部链接、精确路径和显式授权', async () => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rcm-sandbox-resources-')))
  const cwd = path.join(base, 'work')
  const assets = path.join(cwd, 'assets')
  try {
    await fs.mkdir(assets, { recursive: true })
    for (const name of ['one.dat', 'two.dat', 'single.dat']) {
      await fs.writeFile(path.join(base, name), 'shared')
      await fs.link(path.join(base, name), path.join(name === 'single.dat' ? cwd : assets, name))
    }
    await fs.writeFile(path.join(cwd, 'local'), 'local')
    await fs.link(path.join(cwd, 'local'), path.join(cwd, 'local-alias'))
    assert.ok(
      !(await sandbox.createPolicy({ cwd, includeTools: false })).filesystem.rules.some(
        (rule) => rule.shared && rule.path.startsWith(cwd + path.sep),
      ),
    )
    assert.deepEqual(
      await discoverSharedPaths(cwd),
      [
        { path: assets, files: 2 },
        { path: path.join(cwd, 'single.dat'), files: 1 },
      ].sort((a, b) => a.path.localeCompare(b.path)),
    )
    const selected = await sandbox.createPolicy({
      cwd,
      includeTools: false,
      sharedPaths: [assets, path.join(cwd, 'single.dat')],
    })
    assert.deepEqual(
      selected.filesystem.rules.filter(
        (rule) => rule.shared && rule.path.startsWith(cwd + path.sep),
      ),
      [
        { path: assets, access: 'read', shared: true },
        { path: path.join(cwd, 'single.dat'), access: 'read', shared: true },
      ].sort((a, b) => a.path.localeCompare(b.path)),
    )
    await assertLocalAliases(cwd, selected.filesystem.rules)
    await assert.rejects(sandbox.createPolicy({ cwd, sharedPaths: [cwd] }), {
      code: 'SANDBOX_INVALID_POLICY',
    })
  } finally {
    await fs.rm(base, { recursive: true, force: true })
  }
})

test('非预置工具仅发现真实可执行文件，不自动授予文件权限', async () => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rcm-sandbox-tools-')))
  const cwd = path.join(base, 'work')
  const tool = path.join(base, 'tools')
  const original = process.env.PATH
  try {
    await fs.mkdir(cwd)
    await fs.mkdir(tool)
    const name = process.platform === 'win32' ? 'custom-tool.exe' : 'custom-tool'
    const executable = path.join(tool, name)
    await fs.writeFile(executable, 'fixture', { mode: 0o755 })
    await fs.writeFile(path.join(tool, 'not-a-tool.txt'), 'data')
    process.env.PATH = [tool, cwd, tool, '.', path.parse(base).root].join(path.delimiter)
    assert.ok(
      (await discoverToolPaths(cwd)).some(
        (item) => item.path === executable && item.names.includes(name) && !item.default,
      ),
    )
    const defaults = await sandbox.createPolicy({ cwd })
    assert.ok(
      !defaults.filesystem.rules.some((rule) => rule.path === tool || rule.path === executable),
    )
    const selected = await sandbox.createPolicy({ cwd, readPaths: [tool] })
    assert.ok(
      selected.filesystem.rules.some((rule) => rule.path === tool && rule.access === 'read'),
    )
  } finally {
    if (original === undefined) delete process.env.PATH
    else process.env.PATH = original
    await fs.rm(base, { recursive: true, force: true })
  }
})

test('共享只读硬链接可用，源码及跨显式禁止规则的硬链接仍拒绝', async () => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rcm-sandbox-shared-')))
  const cwd = path.join(base, 'work')
  const store = path.join(cwd, 'assets')
  const source = path.join(cwd, 'source.js')
  const shared = path.join(store, 'package.js')
  const outside = path.join(base, 'external.js')
  const privateDir = path.join(base, 'private')
  const secret = path.join(privateDir, 'credential.txt')
  const deniedAlias = path.join(store, 'alias.txt')
  const rules = [
    { path: cwd, access: 'write' },
    { path: store, access: 'read', shared: true },
    { path: privateDir, access: 'deny' },
  ]
  try {
    await fs.mkdir(store, { recursive: true })
    await fs.mkdir(privateDir)
    await fs.writeFile(outside, 'dependency')
    await fs.writeFile(secret, 'private')
    await fs.link(outside, shared)
    await assertLocalAliases(cwd, rules)
    await fs.link(outside, source)
    await assert.rejects(assertLocalAliases(cwd, rules), { code: 'SANDBOX_UNSUPPORTED_POLICY' })
    await fs.unlink(source)
    await fs.link(secret, deniedAlias)
    await assert.rejects(assertLocalAliases(cwd, rules), {
      code: 'SANDBOX_UNSUPPORTED_POLICY',
      message: /硬链接指向显式禁止访问/,
    })
    await fs.unlink(deniedAlias)
    await assert.rejects(
      assertLocalAliases(
        cwd,
        rules.map(({ path, access }) => ({ path, access })),
      ),
      { code: 'SANDBOX_UNSUPPORTED_POLICY' },
    )
    await assertLocalAliases(cwd, rules)
  } finally {
    await fs.rm(base, { recursive: true, force: true })
  }
})
