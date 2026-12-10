import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { Operations, type RpcRequest } from '@rcm/protocol'

import {
  operationApprovalContext,
  operationApprovalWaitMs,
  operationHandler,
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
