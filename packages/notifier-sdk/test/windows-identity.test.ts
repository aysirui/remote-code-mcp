import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import {
  registerIdentity,
  toastActivatorClsid,
  validRegistration,
} from '../src/adapters/windows/identity'

async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), 'notifier-identity-'))
  const helper = path.join(directory, 'snoretoast-x64.exe')
  const shortcut = path.join(directory, 'Demo.lnk')
  const icon = path.join(directory, 'icon.png')
  const brand = { appId: 'demo.app', appName: 'Demo', directory, logo: async () => Buffer.alloc(0) }
  const state = {
    shortcut,
    shortcutExists: true,
    appId: brand.appId,
    activator: toastActivatorClsid,
    target: helper,
    server: helper.includes(' ') ? '"' + helper + '"' : helper,
    customActivator: toastActivatorClsid,
    displayName: brand.appName,
    iconUri: icon,
  }
  await writeFile(shortcut, 'old')
  const run = jest.fn(async (executable: string, args: string[]) => {
    if (executable === helper) {
      expect(args).toEqual(['-install', shortcut, helper, brand.appId])
      await writeFile(shortcut, 'new')
      Object.assign(state, {
        shortcutExists: true,
        appId: brand.appId,
        activator: toastActivatorClsid,
        target: helper,
        server: helper,
      })
      return ''
    }
    const script = Buffer.from(args.at(-1)!, 'base64').toString('utf16le')
    if (script.includes("SetValue('CustomActivator'")) {
      Object.assign(state, {
        customActivator: toastActivatorClsid,
        displayName: brand.appName,
        iconUri: icon,
        server: helper.includes(' ') ? '"' + helper + '"' : helper,
      })
      return ''
    }
    return JSON.stringify(state)
  })
  return { directory, helper, shortcut, icon, brand, state, run }
}

test('有效注册直接复用，不执行原生安装或修改注册表', async () => {
  const f = await fixture()
  try {
    expect(await registerIdentity(f.brand, f.helper, f.icon, f.run)).toBe(f.brand.appId)
    expect(f.run).toHaveBeenCalledTimes(1)
    expect(await readFile(f.shortcut, 'utf8')).toBe('old')
  } finally {
    await rm(f.directory, { recursive: true, force: true })
  }
})

test('修复旧品牌注册缺失 CustomActivator，不重建有效快捷方式', async () => {
  const f = await fixture()
  try {
    f.state.customActivator = ''
    expect(await registerIdentity(f.brand, f.helper, f.icon, f.run)).toBe(f.brand.appId)
    expect(f.run).toHaveBeenCalledTimes(3)
    expect(f.run.mock.calls.some(([command]) => command === f.helper)).toBe(false)
    expect(f.state.customActivator).toBe(toastActivatorClsid)
  } finally {
    await rm(f.directory, { recursive: true, force: true })
  }
})

test('旧 COM 路径或快捷方式激活器不匹配时，重新调用原生安装并验证', async () => {
  const f = await fixture()
  try {
    f.state.activator = '{00000000-0000-0000-0000-000000000000}'
    f.state.server = 'C:\\obsolete\\snoretoast-x64.exe'
    expect(validRegistration(f.state, f.brand, f.helper)).toBe(false)
    expect(await registerIdentity(f.brand, f.helper, f.icon, f.run)).toBe(f.brand.appId)
    expect(f.run.mock.calls.some(([command]) => command === f.helper)).toBe(true)
    expect(await readFile(f.shortcut, 'utf8')).toBe('new')
  } finally {
    await rm(f.directory, { recursive: true, force: true })
  }
})

test('快捷方式名称冲突时不覆盖其他应用，原生修复失败时恢复旧快捷方式', async () => {
  const f = await fixture()
  try {
    f.state.appId = 'other.app'
    await expect(registerIdentity(f.brand, f.helper, f.icon, f.run)).rejects.toThrow(
      'WINDOWS_SHORTCUT_IDENTITY_CONFLICT',
    )
    expect(f.run).toHaveBeenCalledTimes(1)
    expect(await readFile(f.shortcut, 'utf8')).toBe('old')
    f.state.appId = f.brand.appId
    f.state.activator = ''
    f.run
      .mockImplementationOnce(async () => JSON.stringify(f.state))
      .mockRejectedValueOnce(Error('install failed'))
    await expect(registerIdentity(f.brand, f.helper, f.icon, f.run)).rejects.toThrow(
      'install failed',
    )
    expect(await readFile(f.shortcut, 'utf8')).toBe('old')
  } finally {
    await rm(f.directory, { recursive: true, force: true })
  }
})
