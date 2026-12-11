import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { brandRevision, runHelper } from '../src/adapters/branding'
import { prepareIdentity } from '../src/adapters/macos/identity'

// 自动化只验证 SDK 的缓存及命令编排，不在 CI 实际注册或签名 macOS 应用。
jest.mock('../src/adapters/branding', () => ({
  ...jest.requireActual('../src/adapters/branding'),
  runHelper: jest.fn(),
  pngIcon: jest.fn(async () => Buffer.from('icon')),
}))

const run = jest.mocked(runHelper)
const helperPath = path.join('Contents', 'MacOS', 'terminal-notifier')

async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), 'notifier-macos-'))
  const packageRoot = path.join(directory, 'package')
  const source = path.join(packageRoot, 'vendor', 'mac.noindex', 'terminal-notifier.app')
  const brand = {
    appId: 'demo.app',
    appName: 'Demo',
    directory: path.join(directory, 'cache'),
    logo: async () => Buffer.from('logo'),
  }
  await mkdir(path.join(source, 'Contents', 'MacOS'), { recursive: true })
  await mkdir(path.join(source, 'Contents', 'Resources'), { recursive: true })
  await writeFile(path.join(source, helperPath), 'helper')
  await writeFile(path.join(source, 'Contents', 'Info.plist'), 'plist')
  const revision = brandRevision(
    Buffer.from('helper'),
    await brand.logo(),
    JSON.stringify(['notifier-macos-v2', brand.appId, brand.appName]),
  )
  const destination = path.join(brand.directory, revision, 'Demo.app')
  run.mockReset()
  run.mockImplementation(async (executable, args) => {
    if (executable.endsWith('plutil') && args[0] === '-extract') return brand.appId + '\n'
    return ''
  })
  return { directory, packageRoot, source, brand, destination }
}

test('macOS 有效缓存验证签名和身份后复用，不重复生成签名应用', async () => {
  const f = await fixture()
  try {
    await mkdir(path.join(f.destination, 'Contents', 'MacOS'), { recursive: true })
    await writeFile(path.join(f.destination, helperPath), 'cached')
    expect(await prepareIdentity(f.packageRoot, f.brand)).toBe(path.join(f.destination, helperPath))
    expect(await readFile(path.join(f.destination, helperPath), 'utf8')).toBe('cached')
    expect(
      run.mock.calls.some(
        ([command, args]) => command.endsWith('codesign') && args[0] === '--verify',
      ),
    ).toBe(true)
    expect(
      run.mock.calls.some(
        ([command, args]) => command.endsWith('codesign') && args[0] === '--force',
      ),
    ).toBe(false)
  } finally {
    await rm(f.directory, { recursive: true, force: true })
  }
})

test('macOS 缓存缺失辅助程序时重建，原生注册失败时恢复旧缓存', async () => {
  const f = await fixture()
  try {
    await mkdir(f.destination, { recursive: true })
    await writeFile(path.join(f.destination, 'old'), 'old')
    run.mockImplementation(async (executable, args) => {
      if (executable.endsWith('plutil') && args[0] === '-extract') return f.brand.appId
      if (executable.endsWith('lsregister')) throw Error('register failed')
      return ''
    })
    await expect(prepareIdentity(f.packageRoot, f.brand)).rejects.toThrow('register failed')
    expect(await readFile(path.join(f.destination, 'old'), 'utf8')).toBe('old')
    run.mockImplementation(async (executable, args) =>
      executable.endsWith('plutil') && args[0] === '-extract' ? f.brand.appId : '',
    )
    expect(await prepareIdentity(f.packageRoot, f.brand)).toBe(path.join(f.destination, helperPath))
    expect(await readFile(path.join(f.destination, helperPath), 'utf8')).toBe('helper')
    expect(
      run.mock.calls.some(
        ([command, args]) => command.endsWith('codesign') && args[0] === '--force',
      ),
    ).toBe(true)
  } finally {
    await rm(f.directory, { recursive: true, force: true })
  }
})
