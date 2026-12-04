import type { Operation, RpcRequest } from '@rcm/protocol'

import { requiresApproval } from '../src/requests/approval-policy'
import type { LocalWorkspace } from '../src/workspace/state'

const workspace = (policies: LocalWorkspace['policies']): LocalWorkspace => ({
  id: 'workspace',
  name: 'demo',
  root: '/tmp/demo',
  enabled: true,
  policies,
})
const request = (operation: Operation, payload: unknown = {}): RpcRequest => ({
  kind: 'request',
  version: 2,
  id: 'request',
  workspaceId: 'workspace',
  operation,
  payload,
  deadlineAt: Date.now() + 60000,
})

test.each<Operation>([
  'file.read',
  'file.write',
  'git.status',
  'git.add',
  'command.list',
  'command.run',
])('%s 只有审批执行才需要确认', async (operation) => {
  for (const policy of ['deny', 'approval', 'allow'] as const) {
    const w = workspace({
      fileRead: policy,
      fileWrite: policy,
      gitRead: policy,
      gitWrite: policy,
      command: policy,
    })
    await expect(requiresApproval(w, request(operation))).resolves.toBe(policy === 'approval')
  }
})
