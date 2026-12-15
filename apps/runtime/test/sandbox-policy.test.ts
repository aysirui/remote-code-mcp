import path from 'node:path'

import {
  runtimeManagedPolicy,
  validateRuntimeSandboxPolicy,
} from '../src/operations/command/execution/sandbox-policy'

const root = path.resolve('fixture-workspace')
const base = { filesystem: { baseline: 'native', rules: [{ path: root, access: 'write' }] } }

test('运行时自动迁移旧工作区目录默认值，保留其他权限和环境变量', () => {
  const old = {
    ...base,
    network: { egress: 'deny' },
    environment: {
      inherit: 'minimal',
      set: {
        HOME: root,
        TMP: root,
        TEMP: root,
        TMPDIR: root,
        USERPROFILE: root,
        LOCALAPPDATA: root,
        CI: '1',
      },
    },
  }
  const result = runtimeManagedPolicy(old, root)
  expect(result.environment).toEqual({
    inherit: 'minimal',
    managedDirectories: true,
    set: { CI: '1' },
  })
  expect(result.filesystem).toEqual(base.filesystem)
  expect(result.network).toEqual(old.network)
  expect(old.environment.set.HOME).toBe(root)
  expect(runtimeManagedPolicy(result, root)).toEqual(result)
})

test('运行时不能关闭目录自动管理，非默认自定义目录冲突必须拒绝', () => {
  expect(runtimeManagedPolicy(base, root).environment).toMatchObject({ managedDirectories: true })
  expect(() =>
    runtimeManagedPolicy(
      { ...base, environment: { set: { HOME: path.join(root, 'custom') } } },
      root,
    ),
  ).toThrow('自动管理')
  expect(() => runtimeManagedPolicy({ ...base, environment: { exclude: ['TEMP'] } }, root)).toThrow(
    '自动管理',
  )
})

test('实际执行验证返回规范化策略并保留 Runtime 保护规则', async () => {
  const protectedPath = path.resolve('fixture-protected')
  const result = await validateRuntimeSandboxPolicy(
    { ...base, environment: { set: { HOME: root, LOCALAPPDATA: root } } },
    protectedPath,
    root,
  )
  expect(result.environment).toMatchObject({ managedDirectories: true, set: {} })
  expect(result.filesystem.rules).toContainEqual({ path: protectedPath, access: 'deny' })
})
