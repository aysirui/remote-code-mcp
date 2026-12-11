import type { RpcRequest } from '@rcm/protocol'

import { validateLocalCommand } from '../src/operations/command/core/registry'
import { WRITE_APPROVAL_TIMEOUT_MS, WriteApprovalQueue } from '../src/requests/write-approvals'
import { assertSafeRelativePath } from '../src/workspace/filesystem/path-safety'
import {
  defaultWorkspacePolicies,
  type LocalWorkspace,
  policyForOperation,
} from '../src/workspace/state'

/** 构造有写入权限的工作区，用于验证旧配置与独立策略。 */
const workspace = (
  policies: LocalWorkspace['policies'] = defaultWorkspacePolicies,
): LocalWorkspace => ({
  id: 'workspace-test',
  name: 'demo',
  root: '/tmp/demo',
  enabled: true,
  policies: { ...policies },
})

const request: RpcRequest = {
  kind: 'request',
  version: 2,
  id: 'request-test',
  workspaceId: 'workspace-test',
  operation: 'file.write',
  payload: { path: 'README.md', content: 'updated' },
  deadlineAt: Date.now() + 60000,
}

test('专用操作使用对应权限，通用命令同时受其他领域权限约束', () => {
  const w = workspace({
    fileRead: 'deny',
    fileWrite: 'allow',
    gitRead: 'approval',
    gitWrite: 'deny',
    command: 'allow',
  })
  expect(policyForOperation(w, 'file.read')).toBe('deny')
  expect(policyForOperation(w, 'file.write')).toBe('allow')
  expect(policyForOperation(w, 'git.add')).toBe('deny')
  expect(policyForOperation(w, 'git.log')).toBe('approval')
  expect(policyForOperation(w, 'command.run')).toBe('deny')
  expect(policyForOperation(w, 'command.list')).toBe('allow')
})

test('未知策略不应意外放行', () => {
  const w = workspace({
    ...defaultWorkspacePolicies,
    fileRead: 'invalid' as 'deny',
    command: 'invalid' as 'deny',
  })
  expect(policyForOperation(w, 'file.read')).toBe('deny')
})

test('审批等待上限为五分钟', () => {
  expect(WRITE_APPROVAL_TIMEOUT_MS).toBe(5 * 60 * 1000)
})

test('审批详情只在待处理期间存在，结束后立即从队列移除', async () => {
  const queue = new WriteApprovalQueue()
  const pending = queue.request(
    { ...request, deadlineAt: Date.now() + WRITE_APPROVAL_TIMEOUT_MS + 2000 },
    workspace({
      fileRead: 'approval',
      fileWrite: 'approval',
      gitRead: 'allow',
      gitWrite: 'allow',
      command: 'approval',
    }),
  )
  const [approval] = queue.list()
  expect(approval.expiresAt - approval.createdAt).toBe(WRITE_APPROVAL_TIMEOUT_MS)
  expect(approval.path).toBe('README.md')
  expect(approval.workspaceName).toBe('demo')
  queue.answer(approval.id, false)
  await expect(pending).resolves.toMatchObject({
    approved: false,
    errorCode: 'APPROVAL_DENIED',
    requestHash: expect.any(String),
  })
  expect(queue.list()).toHaveLength(0)
})

test('普通工具在 Server 等待超时前返回审批过期', async () => {
  jest.useFakeTimers()
  try {
    const queue = new WriteApprovalQueue()
    const deadlineAt = Date.now() + WRITE_APPROVAL_TIMEOUT_MS
    const pending = queue.request({ ...request, deadlineAt }, workspace())
    expect(queue.list()[0].expiresAt).toBe(deadlineAt - 1000)
    jest.advanceTimersByTime(WRITE_APPROVAL_TIMEOUT_MS - 1000)
    await expect(pending).resolves.toMatchObject({ approved: false, errorCode: 'APPROVAL_EXPIRED' })
    expect(queue.list()).toHaveLength(0)
  } finally {
    jest.useRealTimers()
  }
})

test('切换写入策略时可立即取消旧的人工审批请求', async () => {
  const queue = new WriteApprovalQueue()
  const pending = queue.request(
    request,
    workspace({
      fileRead: 'approval',
      fileWrite: 'approval',
      gitRead: 'allow',
      gitWrite: 'allow',
      command: 'approval',
    }),
  )
  expect(queue.list()).toHaveLength(1)
  queue.rejectWorkspace('workspace-test')
  await expect(pending).resolves.toMatchObject({ approved: false, requestHash: expect.any(String) })
  expect(queue.list()).toHaveLength(0)
})

test('Git 可执行程序可作为通用命令登记', () => {
  const gitLog = {
    id: 'recent-commits',
    name: '最近 Git 提交',
    executable: 'git',
    args: ['log'],
  }
  expect(validateLocalCommand(gitLog)).toMatchObject(gitLog)
})

test('Hard Deny 在审批前拒绝路径穿越、绝对路径、ADS 和敏感目录', () => {
  for (const value of [
    '../outside',
    '/etc/passwd',
    'C:secret.txt',
    'file:stream',
    '.git/config',
    '.env.local',
    '.ssh/id_ed25519',
  ]) {
    expect(() => assertSafeRelativePath(value)).toThrow()
  }
})

test('Hard Deny 拒绝 Windows 保留设备名和尾随点空格', () => {
  for (const value of ['CON', 'NUL.txt', 'folder/name.', 'folder/name ']) {
    expect(() => assertSafeRelativePath(value)).toThrow()
  }
})

test('工作区根目录仅允许显式读取，不允许作为文件修改路径', () => {
  expect(() => assertSafeRelativePath('.', false)).toThrow()
  expect(() => assertSafeRelativePath('.', true)).not.toThrow()
})

test('Command Registry 允许直接调用 Git 可执行程序', () => {
  expect(() =>
    validateLocalCommand({
      id: 'git-status',
      name: 'Git 状态',
      executable: 'git',
      args: ['status'],
    }),
  ).not.toThrow()
})

/** 网络断开时清空审批队列；旧审批 ID 不能再次批准。 */
test('取消所有审批后旧请求立即失效且不能重复批准', async () => {
  const queue = new WriteApprovalQueue()
  const first = queue.request(request, workspace())
  const second = queue.request({ ...request, id: 'second' }, workspace())
  const ids = queue.list().map((item) => item.id)
  expect(ids).toHaveLength(2)
  queue.cancelAll()
  expect(queue.list()).toHaveLength(0)
  for (const id of ids) expect(queue.answer(id, true)).toBe(false)
  await expect(first).resolves.toMatchObject({ approved: false })
  await expect(second).resolves.toMatchObject({ approved: false })
})

/** 登记命令的审批风险与提示不应和未登记的临时命令混淆。 */
test('命令审批区分已登记与临时执行', async () => {
  const queue = new WriteApprovalQueue()
  const w = workspace({
    fileRead: 'allow',
    fileWrite: 'allow',
    gitRead: 'allow',
    gitWrite: 'allow',
    command: 'approval',
  })
  const registered = queue.request(
    {
      ...request,
      operation: 'command.run',
      payload: { command: 'typecheck' },
    },
    w,
  )
  try {
    const [item] = queue.list()
    expect(item.command).toMatchObject({ text: 'pnpm run typecheck', registered: true })
  } finally {
    queue.cancelAll()
    await registered
  }

  const temporary = queue.request(
    {
      ...request,
      operation: 'command.run',
      payload: { executable: 'node', args: ['--version'] },
    },
    w,
  )
  try {
    const [item] = queue.list()
    expect(item.command).toMatchObject({ text: 'node --version', registered: false })
  } finally {
    queue.cancelAll()
    await temporary
  }
})
