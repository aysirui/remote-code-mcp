import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { DEFAULT_SETTINGS, Operations, type RpcRequest } from '@rcm/protocol'

import {
  operationApprovalContext,
  operationApprovalWaitMs,
  operationHandler,
  operationRequiresApproval,
} from '../src/operations/dispatch'
import { execute } from '../src/operations/executors'
import { verifyApprovalResource } from '../src/requests/approval-verification'
import type { LocalWorkspace } from '../src/workspace/state'

let root: string
const workspace = (): LocalWorkspace => ({
  id: 'dispatch-test',
  name: 'dispatch-test',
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
const request = (operation: RpcRequest['operation'], payload: unknown): RpcRequest => ({
  kind: 'request',
  version: 2,
  id: 'dispatch-request',
  workspaceId: 'dispatch-test',
  operation,
  payload,
  deadlineAt: Date.now() + 15000,
})
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'rcm-dispatch-')))
  await writeFile(path.join(root, 'sample.txt'), 'original')
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

test('所有已登记操作拥有完整生命周期，未登记操作不执行', () => {
  for (const operation of Operations) {
    const handler = operationHandler(operation)
    expect(handler.validate).toEqual(expect.any(Function))
    expect(handler.approval).toEqual(expect.any(Function))
    expect(handler.execute).toEqual(expect.any(Function))
  }
  expect(() => operationHandler('git.invalid' as RpcRequest['operation'])).toThrow(
    'UNSUPPORTED_OPERATION',
  )
})

test('文件领域执行、审批和资源校验使用同一操作实现，通用入口保留访问限制', async () => {
  const req = request('file.read', { path: 'sample.txt' })
  const approval = await operationApprovalContext(workspace(), req.operation, req.payload)
  expect(approval).toMatchObject({
    path: 'sample.txt',
    preview: '读取文件内容',
    fingerprint: expect.any(String),
  })
  await expect(
    verifyApprovalResource(workspace(), req, approval.fingerprint),
  ).resolves.toBeUndefined()
  await expect(execute(workspace(), req)).resolves.toMatchObject({ content: 'original' })
  await writeFile(path.join(root, 'sample.txt'), 'changed size after approval')
  await expect(verifyApprovalResource(workspace(), req, approval.fingerprint)).rejects.toThrow(
    'APPROVAL_RESOURCE_CHANGED',
  )
  await expect(
    execute({ ...workspace(), policies: { ...workspace().policies, fileRead: 'deny' } }, req),
  ).rejects.toThrow('POLICY_DENIED')
})

test('移动项目时依赖目录整体随行，显式移动和删除依赖执行普通资源检查', async () => {
  const from = 'tooling/eslint-config'
  const to = 'packages/presets/eslint'
  await mkdir(path.join(root, 'packages/presets'), { recursive: true })
  await mkdir(path.join(root, from, 'node_modules/.bin'), { recursive: true })
  await mkdir(path.join(root, from, '.pnpm'))
  await writeFile(path.join(root, from, 'index.mjs'), 'export default []')
  await writeFile(path.join(root, from, 'node_modules/.bin/eslint'), 'launcher')
  const move = request('file.move', { from, to })
  // 依赖内部文件数量超过检查预算，随父目录移动时无需逐个检查。
  for (let i = 0; i < 11; i++) await writeFile(path.join(root, from, '.pnpm', String(i)), 'dep')
  move.settings = { ...DEFAULT_SETTINGS, fileMutationMaxEntries: 10 }
  expect(await operationRequiresApproval(workspace(), move)).toBe(false)
  await expect(execute(workspace(), move)).resolves.toEqual({ from, to, moved: true })
  expect(await readFile(path.join(root, to, 'node_modules/.bin/eslint'), 'utf8')).toBe('launcher')
  await expect(
    execute(workspace(), request('file.move', { from: to + '/node_modules', to: 'deps' })),
  ).resolves.toMatchObject({ moved: true })
  const remove = request('file.delete', { path: to, recursive: true })
  const approvalWorkspace = workspace()
  approvalWorkspace.policies.fileWrite = 'approval'
  expect(await operationRequiresApproval(approvalWorkspace, remove)).toBe(true)
  await expect(execute(workspace(), remove)).resolves.toMatchObject({ deleted: true })
})

test.each(['.env', '.npmrc'])('移动父目录仍拒绝受保护的普通文件 %s', async (name) => {
  await mkdir(path.join(root, 'project/sub'), { recursive: true })
  await mkdir(path.join(root, 'project/node_modules'))
  await writeFile(path.join(root, 'project/sub', name), 'protected')
  await expect(
    execute(workspace(), request('file.move', { from: 'project', to: 'renamed' })),
  ).rejects.toThrow('SENSITIVE_PATH_DENIED')
  expect(await readFile(path.join(root, 'project/sub', name), 'utf8')).toBe('protected')
})

test('同步审批预览保持立即可用，正文不进入外部通知，命令保留独立审批预算', () => {
  const file = request('file.write', { path: 'sample.txt', content: 'private body' })
  const context = operationApprovalContext(workspace(), file.operation, file.payload)
  expect(context).not.toBeInstanceOf(Promise)
  expect(context).toMatchObject({
    preview: 'private body',
    externalDetails: expect.not.stringContaining('private body'),
  })
  const now = Date.now()
  expect(operationApprovalWaitMs({ ...file, deadlineAt: now + 5000 }, 60000, now)).toBe(4000)
  expect(
    operationApprovalWaitMs(
      {
        ...request('command.run', { executable: 'node', args: ['--version'] }),
        deadlineAt: now + 5000,
      },
      60000,
      now,
    ),
  ).toBe(60000)
  expect(operationApprovalContext(workspace(), 'git.status', {})).not.toBeInstanceOf(Promise)
  expect(operationApprovalContext(workspace(), 'command.list', {})).not.toBeInstanceOf(Promise)
})

test('文件复制须同时拥有读写权限，支持二进制且拒绝覆盖和审批期间源变更', async () => {
  const source = Buffer.from([0, 1, 255, 128])
  await writeFile(path.join(root, 'binary.bin'), source)
  const req = request('file.copy', { from: 'binary.bin', to: 'copy.bin' })
  for (const key of ['fileRead', 'fileWrite'] as const) {
    const denied = { ...workspace(), policies: { ...workspace().policies, [key]: 'deny' as const } }
    await expect(execute(denied, req)).rejects.toThrow('POLICY_DENIED')
    const approval = {
      ...workspace(),
      policies: { ...workspace().policies, [key]: 'approval' as const },
    }
    await expect(Promise.resolve(operationRequiresApproval(approval, req))).resolves.toBe(true)
  }
  const approved = await operationApprovalContext(workspace(), req.operation, req.payload)
  await writeFile(path.join(root, 'binary.bin'), Buffer.from([0, 1, 2, 3]))
  await expect(
    execute(workspace(), req, { expectedFingerprint: approved.fingerprint }),
  ).rejects.toThrow('APPROVAL_RESOURCE_CHANGED')
  await writeFile(path.join(root, 'binary.bin'), source)
  await expect(execute(workspace(), req)).resolves.toMatchObject({
    from: 'binary.bin',
    to: 'copy.bin',
    size: 4,
    copied: true,
    sha256: expect.any(String),
  })
  expect(await readFile(path.join(root, 'copy.bin'))).toEqual(source)
  await expect(execute(workspace(), req)).rejects.toThrow('DESTINATION_EXISTS')
  await expect(
    execute(workspace(), request('file.copy', { from: 'binary.bin', to: '../outside.bin' })),
  ).rejects.toThrow()
  await mkdir(path.join(root, 'folder'))
  await expect(
    execute(workspace(), request('file.copy', { from: 'folder', to: 'copy-folder' })),
  ).rejects.toThrow('NOT_REGULAR_FILE')
})

test('文件查找按名称匹配并限制类型、范围和敏感路径', async () => {
  await mkdir(path.join(root, 'src'))
  await mkdir(path.join(root, 'src', 'dir.txt'))
  await writeFile(path.join(root, 'src', 'demo.TXT'), 'content')
  await writeFile(path.join(root, '.env'), 'secret')
  const req = request('file.find', { pattern: '*.txt', type: 'file', caseSensitive: false })
  await expect(execute(workspace(), req)).resolves.toMatchObject({
    value: [
      { path: 'sample.txt', type: 'file' },
      { path: 'src/demo.TXT', type: 'file' },
    ],
    complete: true,
  })
  await expect(execute(workspace(), request('file.find', { pattern: '*' }))).resolves.toMatchObject(
    { value: expect.not.arrayContaining([expect.objectContaining({ path: '.env' })]) },
  )
  await expect(
    execute({ ...workspace(), policies: { ...workspace().policies, fileRead: 'deny' } }, req),
  ).rejects.toThrow('POLICY_DENIED')
})

test('ripgrep 固定文本搜索保持大小写、原始行号、隐藏模板及 UTF-8 边界', async () => {
  await mkdir(path.join(root, 'src'))
  await writeFile(path.join(root, 'src', 'a [x].txt'), 'first\r\nneedle.*\r\nNeedle.*\nneedle.*\n')
  await writeFile(path.join(root, '.env.example'), 'needle.*')
  await writeFile(path.join(root, '.env'), 'needle.*')
  await writeFile(path.join(root, 'binary.bin'), Buffer.from([0, ...Buffer.from('needle.*')]))
  await writeFile(
    path.join(root, 'invalid.txt'),
    Buffer.concat([Buffer.from('needle.*'), Buffer.from([255])]),
  )
  await writeFile(path.join(root, 'ignore.txt'), 'needle.*')
  await writeFile(path.join(root, '.gitignore'), 'ignore.txt\n')
  const result = await execute(workspace(), request('file.search', { query: 'needle.*' }))
  expect(result).toMatchObject({
    value: expect.arrayContaining([
      { path: 'src/a [x].txt', line: 2, text: 'needle.*\r' },
      { path: 'src/a [x].txt', line: 4, text: 'needle.*' },
      { path: '.env.example', line: 1, text: 'needle.*' },
      { path: 'ignore.txt', line: 1, text: 'needle.*' },
    ]),
    complete: true,
  })
  expect(result).toMatchObject({ value: expect.any(Array) })
  expect((result as { value: unknown[] }).value).toHaveLength(4)
  await expect(
    execute(workspace(), request('file.search', { query: 'first\nneedle' })),
  ).resolves.toMatchObject({ value: [] })
})

test('文件名查找使用成熟通配库并包含空目录，方括号保持字面含义', async () => {
  await mkdir(path.join(root, 'empty [x]'))
  await writeFile(path.join(root, 'file [x].txt'), 'data')
  await expect(
    execute(workspace(), request('file.find', { pattern: '*[x]*' })),
  ).resolves.toMatchObject({
    value: [
      { path: 'empty [x]', type: 'directory' },
      { path: 'file [x].txt', type: 'file' },
    ],
    complete: true,
  })
})

test('移动与删除统一拒绝非法路径及工作区根目录，审批前与实际执行使用相同错误码', async () => {
  for (const [invalid, code] of [
    ['.', 'HARD_DENY_PATH_SEGMENT'],
    ['src//file.txt', 'HARD_DENY_PATH_SEGMENT'],
    ['../outside', 'HARD_DENY_PATH_SEGMENT'],
    ['C:/outside', 'HARD_DENY_INVALID_PATH'],
    ['.env', 'SENSITIVE_PATH_DENIED'],
  ]) {
    for (const req of [
      request('file.delete', { path: invalid, recursive: true }),
      request('file.move', { from: invalid, to: 'moved.txt' }),
      request('file.move', { from: 'sample.txt', to: invalid }),
    ]) {
      const handler = operationHandler(req.operation)
      await expect(
        handler.validate(workspace(), req.payload, DEFAULT_SETTINGS, req.deadlineAt),
      ).rejects.toThrow(code)
      await expect(execute(workspace(), req)).rejects.toThrow(code)
    }
  }
  expect(await readFile(path.join(root, 'sample.txt'), 'utf8')).toBe('original')
})
