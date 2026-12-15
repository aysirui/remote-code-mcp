import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { wrapProcess } from '../dist/adapters/mxc/process.js'
import { sandbox, validatePolicy } from '../dist/index.js'
import {
  createExecutionDirectories,
  managedTemporaryRoot,
  retryCleanup,
} from '../dist/temporary.js'

const policy = { filesystem: { rules: [] }, environment: { managedDirectories: true } }

test('默认运行目录由 Sandbox 管理，禁止冲突的手动变量', async () => {
  const cwd = await fs.realpath(await fs.mkdtemp(path.join(process.cwd(), '.rcm-default-temp-')))
  try {
    const defaults = await sandbox.createPolicy({
      cwd,
      includeTools: false,
      includeSharedResources: false,
    })
    assert.equal(defaults.environment.managedDirectories, true)
    assert.equal(defaults.environment.set.TEMP, undefined)
    if (process.platform === 'win32') {
      const node = await fs.realpath(process.execPath)
      assert.ok(
        defaults.filesystem.rules.some((rule) => rule.path === node && rule.access === 'read'),
      )
    }
  } finally {
    await fs.rm(cwd, { recursive: true, force: true })
  }
  for (const environment of [
    { set: { TEMP: process.cwd() } },
    { include: ['HOME'] },
    { exclude: ['LOCALAPPDATA'] },
  ]) {
    assert.throws(
      () => validatePolicy({ ...policy, environment: { ...policy.environment, ...environment } }),
      {
        code: 'SANDBOX_INVALID_POLICY',
      },
    )
  }
})

test('私有目录分配、并发隔离、冲突拒绝和清理', async (t) => {
  // 单元测试使用独立夹具，避免依赖当前宿主 PSEC TEMP 映射。
  const base = await fs.realpath(await fs.mkdtemp(path.join(process.cwd(), '.rcm-temp-test-')))
  t.mock.method(os, 'tmpdir', () => base)
  const host = { PATH: 'fixture', HOME: 'host-home', LOCALAPPDATA: 'host-profile' }
  try {
    const a = await createExecutionDirectories(policy, host)
    const b = await createExecutionDirectories(policy, host)
    try {
      assert.equal(host.HOME, 'host-home')
      if (process.platform === 'linux') {
        assert.equal(a.path, undefined)
        assert.equal(a.environment.TEMP, '/tmp')
        assert.equal(a.environment.LOCALAPPDATA, undefined)
      } else {
        assert.equal(await managedTemporaryRoot(policy), base)
        assert.ok(a.path.startsWith(base + path.sep))
        assert.notEqual(a.path, b.path)
        assert.ok((await fs.stat(a.environment.TEMP)).isDirectory())
        assert.ok((await fs.stat(a.environment.HOME)).isDirectory())
        if (process.platform === 'win32')
          assert.ok((await fs.stat(a.environment.LOCALAPPDATA)).isDirectory())
        await fs.writeFile(path.join(a.environment.TEMP, 'owned'), 'data')
        await assert.rejects(
          createExecutionDirectories(
            { ...policy, filesystem: { rules: [{ path: base, access: 'deny' }] } },
            host,
          ),
          { code: 'SANDBOX_UNSUPPORTED_POLICY' },
        )
      }
      await a.release()
      await a.release()
      if (a.path) {
        await assert.rejects(fs.stat(a.path), { code: 'ENOENT' })
        assert.ok((await fs.stat(b.path)).isDirectory())
      }
    } finally {
      await Promise.all([a.release(), b.release()])
    }
    assert.deepEqual(await fs.readdir(base), [])
  } finally {
    await fs.rm(base, { recursive: true, force: true })
  }
})

test('已确认释放的目录删除失败后可安全重试', { skip: process.platform === 'linux' }, async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(process.cwd(), '.rcm-temp-retry-')))
  t.mock.method(os, 'tmpdir', () => base)
  try {
    const resource = await createExecutionDirectories(policy, {})
    const realRemove = fs.rm.bind(fs)
    let blocked = true
    t.mock.method(fs, 'rm', async (target, options) => {
      if (target === resource.path && blocked) throw Error('模拟文件暂时被占用')
      return realRemove(target, options)
    })
    await assert.rejects(resource.release(), { code: 'SANDBOX_CLEANUP_FAILED' })
    assert.ok((await fs.stat(resource.path)).isDirectory())
    blocked = false
    await retryCleanup()
    await assert.rejects(fs.stat(resource.path), { code: 'ENOENT' })
  } finally {
    await fs.rm(base, { recursive: true, force: true })
  }
})

test('原生终态与释放成功后才清理目录，失败时保留', async () => {
  const events = []
  const native = {
    standardInput: null,
    standardOutput: null,
    standardError: null,
    warnings: [],
    async wait() {
      events.push('wait')
      return { exitCode: 0, timedOut: false }
    },
    kill() {
      events.push('kill')
    },
    dispose() {
      events.push('dispose')
    },
  }
  const child = wrapProcess(native, undefined, [], async () => {
    events.push('release')
  })
  await child.wait()
  assert.deepEqual(events, ['wait'])
  await child.dispose()
  await child.dispose()
  assert.deepEqual(events, ['wait', 'dispose', 'release'])
  const failed = wrapProcess(
    {
      ...native,
      dispose() {
        throw Error('native cleanup')
      },
    },
    undefined,
    [],
    async () => {
      assert.fail('原生释放失败时不可清理')
    },
  )
  await failed.wait()
  await assert.rejects(failed.dispose(), { code: 'SANDBOX_CLEANUP_FAILED' })
})
