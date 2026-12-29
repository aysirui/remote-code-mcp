import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

import type { RpcRequest } from '@rcm/protocol'

import { LocalEvents } from '../src/local/local-events'
import { startLocalServer } from '../src/local/local-server'
import { logger } from '../src/logger'
import { execute } from '../src/operations/executors'
import { inspectDeleteTarget } from '../src/operations/file/tools/delete/snapshot'
import { mkdirChecked } from '../src/operations/file/tools/mkdir'
import { moveChecked } from '../src/operations/file/tools/move'
import { gitAdd } from '../src/operations/git/tools/staging/add'
import { gitDiff } from '../src/operations/git/tools/worktree/diff'
import { gitStatus } from '../src/operations/git/tools/worktree/status'
import { WriteApprovalQueue } from '../src/requests/write-approvals'
import { readFileBytes } from '../src/workspace/filesystem/io'
import type { LocalWorkspace } from '../src/workspace/state'

let base: string
let root: string
const workspace = (): LocalWorkspace => ({
  id: 'security-test',
  name: '安全测试',
  root,
  enabled: true,
  policies: {
    fileRead: 'allow',
    fileWrite: 'allow',
    gitRead: 'allow',
    gitWrite: 'allow',
    command: 'allow',
  },
})
const rpc = (operation: RpcRequest['operation'], payload: unknown): RpcRequest => ({
  kind: 'request',
  version: 2,
  id: 'test',
  workspaceId: 'security-test',
  operation,
  payload,
  deadlineAt: Date.now() + 10000,
})
const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: root, stdio: 'pipe' }).toString()
const initGit = async () => {
  git('init')
  git('config', 'user.name', '安全测试')
  git('config', 'user.email', 'audit@example.invalid')
  await fs.writeFile(path.join(root, 'sample.txt'), 'baseline')
  git('add', 'sample.txt')
  git(
    '-c',
    'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'),
    'commit',
    '-m',
    'baseline',
  )
}

beforeEach(async () => {
  // 先规范化临时目录，模拟真实授权，并让路径替换用例从有效授权开始。
  base = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'rcm-hardening-'))
  root = path.join(base, 'workspace')
  await fs.mkdir(root)
})
afterEach(async () => {
  // 仅删除本用例创建的临时树。
  if (
    path.dirname(base) !== (await fs.realpath(os.tmpdir())) ||
    !path.basename(base).startsWith('rcm-hardening-')
  )
    throw Error('INVALID_TEST_CLEANUP')
  await fs.rm(base, { recursive: true, force: true })
})

test('本地管理 API 的大小写变体均不能绕过令牌，写入审批也受保护', async () => {
  const approvals = new WriteApprovalQueue()
  const pending = approvals.request(
    rpc('file.write', { path: 'sample.txt', content: 'safe' }),
    workspace(),
  )
  const approval = approvals.list()[0]
  let statusError = false
  const server = startLocalServer({
    port: 0,
    localKey: 'test-local-key',
    config: { version: 2, name: '测试', activeServerId: 'server', servers: [], workspaces: [] },
    approvals,
    events: new LocalEvents(),
    status: () => {
      if (statusError) throw Error('private-status-value')
      return { private: 'status' }
    },
    disconnect: () => {},
    connect: () => {},
    sync: async () => {},
  })
  await new Promise<void>((resolve) => server.on('listening', resolve))
  const port = (server.address() as { port: number }).port
  /** 默认使用连接的实际地址；额外请求头用于验证 Host 和 Origin 校验。 */
  const request = (url: string, token?: string, post = false, headers?: http.OutgoingHttpHeaders) =>
    new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: url,
          method: post ? 'POST' : 'GET',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: 'Bearer ' + token } : {}),
            ...headers,
          },
        },
        (res) => {
          res.resume()
          res.on('end', () => resolve(res.statusCode!))
        },
      )
      req.on('error', reject)
      req.end(post ? JSON.stringify({ approve: true }) : undefined)
    })
  const logs = jest.spyOn(logger, 'error').mockImplementation(() => undefined)
  const debug = jest.spyOn(logger, 'debug').mockImplementation(() => undefined)
  try {
    for (const prefix of ['/local/api', '/LOCAL/API', '/Local/Api']) {
      expect(await request(prefix + '/status')).toBe(401)
      expect(await request(prefix + '/write-approvals/' + approval.id, undefined, true)).toBe(401)
    }
    expect(approvals.list()).toHaveLength(1)
    expect(await request('/local/api/status', 'wrong-key')).toBe(401)
    expect(
      await request('/local/api/status', 'test-local-key', false, { Host: '127.0.0.1:0' }),
    ).toBe(403)
    expect(
      await request('/local/api/status', 'test-local-key', false, { Origin: 'http://127.0.0.1:0' }),
    ).toBe(403)
    expect(
      await request('/local/api/status?view=full', 'test-local-key', false, {
        Origin: `http://127.0.0.1:${port}`,
      }),
    ).toBe(200)
    expect(debug).toHaveBeenCalledWith(
      'local.request.completed',
      expect.objectContaining({
        url: '/local/api/status?view=full',
        query: { view: 'full' },
      }),
    )
    statusError = true
    expect(await request('/local/api/status?token=private-query', 'test-local-key')).toBe(500)
    expect(logs).toHaveBeenCalledWith(
      'local.request.exception',
      expect.objectContaining({
        code: 'LOCAL_INTERNAL_ERROR',
        url: '/local/api/status?token=private-query',
        query: { token: 'private-query' },
        error: { message: 'private-status-value' },
      }),
    )
    expect(logs).toHaveBeenCalledWith(
      'local.request.failed',
      expect.objectContaining({
        httpStatus: 500,
        route: '/status',
        method: 'GET',
        url: '/local/api/status?token=private-query',
        query: { token: 'private-query' },
      }),
    )
    expect(logs).toHaveBeenCalledWith(
      'local.request.failed',
      expect.objectContaining({
        httpStatus: 401,
        method: 'POST',
        url: `/LOCAL/API/write-approvals/${approval.id}`,
        body: { approve: true },
      }),
    )
    expect(JSON.stringify([logs.mock.calls, debug.mock.calls])).not.toMatch(
      /wrong-key|test-local-key/,
    )
  } finally {
    debug.mockRestore()
    logs.mockRestore()
    approvals.cancelAll()
    await pending
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('硬链接不能被读取、搜索、写入、移动、递归检查或 Git 暂存', async () => {
  await initGit()
  const outside = path.join(base, 'private.txt')
  await fs.writeFile(outside, 'PRIVATE_CANARY')
  await fs.link(outside, path.join(root, 'alias.txt'))
  await expect(
    execute(workspace(), rpc('file.stat', { path: 'alias.txt' })),
  ).resolves.toMatchObject({ type: 'file' })
  await expect(readFileBytes(workspace(), 'alias.txt', 512 * 1024)).rejects.toThrow(
    'HARD_DENY_HARDLINK',
  )
  await expect(execute(workspace(), rpc('file.read', { path: 'alias.txt' }))).rejects.toThrow(
    'HARD_DENY_HARDLINK',
  )
  const matches = await execute(
    workspace(),
    rpc('file.search', { path: '.', query: 'PRIVATE_CANARY' }),
  )
  expect(matches).toMatchObject({
    value: [],
    complete: false,
    skippedCount: 1,
    warnings: [{ code: 'HARD_DENY_HARDLINK', count: 1 }],
  })
  await expect(
    execute(workspace(), rpc('file.write', { path: 'alias.txt', content: 'changed' })),
  ).rejects.toThrow('HARD_DENY_HARDLINK')
  await expect(moveChecked(workspace(), 'alias.txt', 'renamed.txt')).rejects.toThrow(
    'HARD_DENY_HARDLINK',
  )
  await expect(inspectDeleteTarget(root)).rejects.toThrow()
  await expect(gitAdd(workspace(), ['alias.txt'])).rejects.toThrow('HARD_DENY_HARDLINK')
  expect(await fs.readFile(outside, 'utf8')).toBe('PRIVATE_CANARY')
})

test('Git diff 不能通过受跟踪的硬链接泄露工作区外内容', async () => {
  await initGit()
  await fs.unlink(path.join(root, 'sample.txt'))
  const outside = path.join(base, 'private.txt')
  await fs.writeFile(outside, 'PRIVATE_CANARY')
  await fs.link(outside, path.join(root, 'sample.txt'))
  await fs.writeFile(path.join(root, 'ordinary.txt'), 'baseline')
  git('add', 'ordinary.txt')
  await fs.writeFile(path.join(root, 'ordinary.txt'), 'safe change')
  const result = await gitDiff(workspace())
  expect(result).toMatchObject({ complete: false, skippedFileCount: 1 })
  expect(result.diff).toContain('safe change')
  expect(result.diff).not.toContain('PRIVATE_CANARY')
  expect(result.warnings).toContainEqual({ path: 'sample.txt', code: 'HARD_DENY_HARDLINK' })
})

test('Git 暂存安全检查保留二进制内容，正常文件 Diff 仍然可用', async () => {
  await initGit()
  const content = Buffer.from([0, 255, 128, 1, 42])
  await fs.writeFile(path.join(root, 'asset.bin'), content)
  await gitAdd(workspace(), ['asset.bin'])
  const staged = execFileSync('git', ['show', ':asset.bin'], { cwd: root })
  expect(staged).toEqual(content)
  await fs.writeFile(path.join(root, 'sample.txt'), 'ordinary changed')
  expect((await gitDiff(workspace())).diff).toContain('ordinary changed')
})

test.each([false, true])('所有 Git 查询拒绝外部 filter，包括 include 配置：%s', async (include) => {
  await initGit()
  await fs.writeFile(
    path.join(root, 'filter.cjs'),
    "require('node:fs').writeFileSync('marker.txt','executed');process.stdin.pipe(process.stdout)",
  )
  if (include) {
    await fs.writeFile(
      path.join(root, '.git', 'filter-config'),
      '[filter "audit"]\n clean = node filter.cjs\n',
    )
    git('config', 'include.path', 'filter-config')
  } else git('config', 'filter.audit.clean', 'node filter.cjs')
  await fs.writeFile(path.join(root, '.gitattributes'), 'sample.txt filter=audit\n')
  await fs.writeFile(path.join(root, 'sample.txt'), 'modified content')
  for (const query of [gitDiff, gitStatus])
    await expect(query(workspace())).rejects.toThrow(
      include ? 'GIT_UNSAFE_CONFIGURATION' : 'GIT_FILTERS_NOT_ALLOWED',
    )
  await expect(fs.stat(path.join(root, 'marker.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
})

test('默认凭据目录及其内部子目录不能作为授权根目录', async () => {
  const privateDir = path.join(root, '.remote-code-mcp')
  await fs.mkdir(path.join(privateDir, 'nested'), { recursive: true })
  await fs.writeFile(path.join(privateDir, 'config.json'), '{"deviceToken":"FAKE"}')
  await expect(
    readFileBytes(workspace(), '.remote-code-mcp/config.json', 512 * 1024),
  ).rejects.toThrow()
  await expect(
    readFileBytes({ ...workspace(), root: privateDir }, 'config.json', 512 * 1024),
  ).rejects.toThrow()
  await expect(
    execute(
      { ...workspace(), root: path.join(privateDir, 'nested') },
      rpc('file.list', { path: '.' }),
    ),
  ).rejects.toThrow()
})

test('工作区祖先被替换为链接时不能重新解释原授权根目录', async () => {
  const originalRoot = root
  const parent = path.join(base, 'parent')
  await fs.mkdir(parent)
  root = path.join(parent, 'project')
  await fs.mkdir(root)
  await fs.writeFile(path.join(root, 'sample.txt'), 'safe')
  const w = workspace()
  const outside = path.join(base, 'outside')
  await fs.mkdir(path.join(outside, 'project'), { recursive: true })
  await fs.writeFile(path.join(outside, 'project', 'sample.txt'), 'PRIVATE_CANARY')
  await fs.rename(parent, path.join(base, 'original-parent'))
  await fs.symlink(outside, parent, process.platform === 'win32' ? 'junction' : 'dir')
  try {
    await expect(readFileBytes(w, 'sample.txt', 512 * 1024)).rejects.toThrow(
      'HARD_DENY_WORKSPACE_ROOT_CHANGED',
    )
  } finally {
    await fs.unlink(parent)
    root = originalRoot
  }
})

test('自定义 Runtime 数据目录按真实路径保护，不能通过重命名或单独授权绕过', async () => {
  const custom = path.join(root, 'custom-runtime-data')
  await fs.mkdir(custom)
  await fs.writeFile(path.join(custom, 'config.json'), 'FAKE_TOKEN')
  const previous = process.env.RUNTIME_DATA_DIR
  let safety!: typeof import('../src/workspace/filesystem/path-safety')
  try {
    process.env.RUNTIME_DATA_DIR = custom
    jest.isolateModules(() => {
      safety = jest.requireActual('../src/workspace/filesystem/path-safety')
    })
  } finally {
    if (previous === undefined) delete process.env.RUNTIME_DATA_DIR
    else process.env.RUNTIME_DATA_DIR = previous
  }
  await expect(
    safety.resolveContentPath(workspace(), 'custom-runtime-data/config.json'),
  ).rejects.toThrow('HARD_DENY_RUNTIME_DATA')
  await expect(safety.resolveContentPath({ ...workspace(), root: custom }, '.')).rejects.toThrow(
    'HARD_DENY_RUNTIME_DATA',
  )
})

test('底层目录创建和移动也拒绝 Windows ADS 与尾随点', async () => {
  await fs.writeFile(path.join(root, 'sample.txt'), 'safe')
  for (const destination of ['file:stream', 'trailing.', 'CON']) {
    await expect(mkdirChecked(workspace(), destination, true)).rejects.toThrow()
    await expect(moveChecked(workspace(), 'sample.txt', destination)).rejects.toThrow()
  }
})

test('Command 审批模式不因解释器标志额外拦截本机固定登记项', async () => {
  const marker = path.join(root, 'command-marker.txt')
  const w = {
    ...workspace(),
    commands: [
      {
        id: 'fixed-script',
        name: '测试',
        executable: process.execPath,
        args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)},'executed')`],
      },
    ],
  }
  w.policies.command = 'approval'
  await expect(execute(w, rpc('command.run', { command: 'fixed-script' }))).resolves.toMatchObject({
    exitCode: 0,
  })
  expect(await fs.readFile(marker, 'utf8')).toBe('executed')
})

test('依赖目录可显式读取与搜索，默认遍历跳过依赖且禁止通过链接修改', async () => {
  const installed = path.join(root, 'node_modules/.pnpm/demo/node_modules/demo')
  await fs.mkdir(installed, { recursive: true })
  await fs.writeFile(path.join(installed, 'index.js'), 'DEPENDENCY_CANARY')
  await fs.symlink(installed, path.join(root, 'node_modules/demo'), 'junction')
  const requested = 'node_modules/demo/index.js'
  await expect(execute(workspace(), rpc('file.read', { path: requested }))).resolves.toMatchObject({
    content: 'DEPENDENCY_CANARY',
  })
  await expect(execute(workspace(), rpc('file.stat', { path: requested }))).resolves.toMatchObject({
    type: 'file',
  })
  await expect(
    execute(
      workspace(),
      rpc('file.search', { path: 'node_modules/demo', query: 'DEPENDENCY_CANARY' }),
    ),
  ).resolves.toMatchObject({
    value: [{ path: requested, line: 1, text: 'DEPENDENCY_CANARY' }],
    complete: true,
  })
  await expect(
    execute(workspace(), rpc('file.search', { path: '.', query: 'DEPENDENCY_CANARY' })),
  ).resolves.toMatchObject({ value: [], complete: true })
  for (const req of [
    rpc('file.write', { path: requested, content: 'changed' }),
    rpc('file.delete', { path: requested }),
    rpc('file.move', { from: requested, to: 'moved.js' }),
  ])
    await expect(execute(workspace(), req)).rejects.toThrow('HARD_DENY_SYMLINK')
  const outside = path.join(base, 'external')
  await fs.mkdir(outside)
  await fs.writeFile(path.join(outside, 'index.js'), 'PRIVATE_CANARY')
  await fs.symlink(outside, path.join(root, 'node_modules/external'), 'junction')
  await expect(
    execute(workspace(), rpc('file.read', { path: 'node_modules/external/index.js' })),
  ).rejects.toThrow('HARD_DENY_SYMLINK_ESCAPE')
  await fs.link(path.join(outside, 'index.js'), path.join(installed, 'outside.js'))
  await expect(
    execute(workspace(), rpc('file.read', { path: 'node_modules/demo/outside.js' })),
  ).rejects.toThrow('HARD_DENY_HARDLINK')
})

test.each(['node_modules', '.pnpm'])(
  '依赖目录 %s 的普通资源遵循文件权限和删除快照检查',
  async (dependency) => {
    const directory = dependency + '/geo-check-test'
    const filename = directory + '/sample.txt'
    const w = workspace()
    const create = rpc('file.mkdir', { path: directory, recursive: true })
    await expect(execute(w, create)).resolves.toMatchObject({ path: directory })
    const written = await execute(w, rpc('file.write', { path: filename, content: 'original' }))
    const { sha256 } = written as { sha256: string }
    await expect(
      execute(w, rpc('file.write', { path: filename, content: 'updated', expectedSha256: sha256 })),
    ).resolves.toMatchObject({ written: true })
    expect(await fs.readFile(path.join(root, filename), 'utf8')).toBe('updated')
    const remove = rpc('file.delete', { path: directory, recursive: true })
    await expect(
      execute({ ...w, policies: { ...w.policies, fileWrite: 'deny' } }, remove),
    ).rejects.toThrow('POLICY_DENIED')
    await fs.writeFile(path.join(root, directory, '.env'), 'protected')
    await expect(execute(w, remove)).rejects.toThrow('SENSITIVE_PATH_DENIED')
    await expect(
      execute(w, rpc('file.write', { path: directory + '/.env', content: 'changed' })),
    ).rejects.toThrow('SENSITIVE_PATH_DENIED')
    await fs.unlink(path.join(root, directory, '.env'))
    await fs.link(path.join(root, filename), path.join(root, directory, 'alias.txt'))
    await expect(execute(w, remove)).rejects.toThrow('HARD_DENY_HARDLINK')
    await fs.unlink(path.join(root, directory, 'alias.txt'))
    await expect(execute(w, remove)).resolves.toMatchObject({ deleted: true })
    await expect(fs.stat(path.join(root, directory))).rejects.toMatchObject({ code: 'ENOENT' })
  },
)

test('证书和密钥允许排他新建，不能据此读取或覆盖已有凭据', async () => {
  await execute(workspace(), rpc('file.mkdir', { path: 'test/fixtures/certs', recursive: true }))
  for (const name of ['local-cert.pem', 'local-key.pem', 'local.key']) {
    const filename = 'test/fixtures/certs/' + name
    await expect(
      execute(workspace(), rpc('file.write', { path: filename, content: 'test fixture' })),
    ).resolves.toMatchObject({ written: true })
    expect(await fs.readFile(path.join(root, filename), 'utf8')).toBe('test fixture')
    await expect(execute(workspace(), rpc('file.read', { path: filename }))).rejects.toThrow(
      'SENSITIVE_PATH_DENIED',
    )
    await expect(
      execute(workspace(), rpc('file.write', { path: filename, content: 'overwritten' })),
    ).rejects.toThrow('SENSITIVE_PATH_DENIED')
  }
  await expect(
    execute(workspace(), rpc('file.write', { path: '.env', content: 'fake' })),
  ).rejects.toThrow('SENSITIVE_PATH_DENIED')
})
