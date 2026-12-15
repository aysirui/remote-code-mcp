import { realpathSync } from 'node:fs'

import type { Operation, RpcRequest } from '@rcm/protocol'

import { requiresApproval } from '../src/requests/approval-policy'
import type { LocalWorkspace } from '../src/workspace/state'

const workspace = (policies: LocalWorkspace['policies']): LocalWorkspace => ({
  id: 'workspace',
  name: 'demo',
  root: realpathSync(process.cwd()),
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

test.each<Operation>(['file.read', 'file.write', 'git.status', 'git.add', 'command.list'])(
  '%s 只有审批执行才需要确认',
  async (operation) => {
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
  },
)

test('普通和高风险临时命令遵循审批模式，明确禁止的命令始终拦截', async () => {
  for (const policy of ['deny', 'approval', 'allow'] as const) {
    const w = workspace({
      fileRead: policy,
      fileWrite: policy,
      gitRead: policy,
      gitWrite: policy,
      command: policy,
    })
    const normal = request('command.run', { executable: 'node', args: ['--version'] })
    const inline = request('command.run', { executable: 'node', args: ['-e', '1+1'] })
    const critical = request('command.run', { executable: 'rm', args: ['-rf', '/'] })
    if (policy === 'deny') {
      await expect(requiresApproval(w, normal)).rejects.toThrow('POLICY_DENIED')
      await expect(requiresApproval(w, inline)).rejects.toThrow('POLICY_DENIED')
    } else {
      await expect(requiresApproval(w, normal)).resolves.toBe(policy === 'approval')
      await expect(requiresApproval(w, inline)).resolves.toBe(policy === 'approval')
      await expect(requiresApproval(w, critical)).rejects.toThrow('COMMAND_SAFETY_DENIED')
    }
  }
})
