import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { validateRuntimeSandboxPolicy } from '../src/operations/command/execution/sandbox-policy'

const root = path.resolve('fixture-workspace')

test('自动设置按当前工作区生成策略，保留额外授权、保护路径与私有环境', async () => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rcm-settings-')))
  try {
    const work = path.join(dir, 'work')
    const runtime = path.join(dir, 'runtime')
    const extra = path.join(dir, 'extra')
    const secret = path.join(work, 'private')
    for (const p of [work, runtime, extra, secret]) await fs.mkdir(p)
    const defaults = await validateRuntimeSandboxPolicy({}, runtime, work)
    expect(defaults.network).toEqual({
      egress: 'allow',
      hostDns: 'allow',
      hostLoopback: 'deny',
      ingress: 'deny',
    })
    expect(defaults.environment?.managedDirectories).toBe(true)
    expect(defaults.filesystem.rules).toEqual(
      expect.arrayContaining([
        { path: work, access: 'write' },
        { path: runtime, access: 'deny' },
      ]),
    )
    const custom = await validateRuntimeSandboxPolicy(
      {
        allowNetwork: false,
        allowHostLoopback: true,
        additionalPaths: [{ path: extra, access: 'read' }],
        protectedPaths: [secret],
        environment: { NODE_ENV: 'test' },
      },
      runtime,
      work,
    )
    expect(custom.filesystem.rules).toEqual(
      expect.arrayContaining([
        { path: extra, access: 'read' },
        { path: secret, access: 'deny' },
      ]),
    )
    expect(custom.network).toEqual({
      egress: 'deny',
      hostDns: 'deny',
      hostLoopback: 'allow',
      ingress: 'allow',
    })
    expect(custom.environment?.set?.NODE_ENV).toBe('test')
    await expect(
      validateRuntimeSandboxPolicy(
        { additionalPaths: [{ path: runtime, access: 'read' }] },
        runtime,
        work,
      ),
    ).rejects.toThrow('Runtime')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}, 30000)

test.each([
  { environment: { RUNTIME_TOKEN: 'x' } },
  { environment: { PATH: 'override' } },
  { allowNetwork: 'true' },
  { unknown: true },
])('无效的自动设置不能降级为默认权限 %j', async (settings) => {
  await expect(
    validateRuntimeSandboxPolicy(settings, path.resolve('private'), root),
  ).rejects.toThrow('沙箱设置无效')
})
