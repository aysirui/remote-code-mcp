import {
  type GitResultNotice,
  renderGitResult,
} from '../src/modules/notification/messages/git-result'

const notice: GitResultNotice = {
  requestId: '603d7404-0000-4000-8000-000000000000',
  deviceName: 'device',
  workspaceName: 'workspace',
  operation: 'git.pull',
  status: 'failed',
  approved: true,
  errorCode: 'GIT_OPERATION_TIMEOUT',
  durationMs: 180013,
}

test('Git 拉取超时通知区分实际执行阶段', () => {
  const fetched = renderGitResult({ ...notice, remoteProgress: 'fetched', timeoutStep: 'snapshot' })
  expect(fetched.title).toBe('RCM Git 操作超时')
  expect(fetched.body).toContain('远程获取：已完成')
  expect(fetched.body).toContain('本地合并：未确认完成')
  expect(fetched.body).toContain('超时步骤：snapshot')
  const fetching = renderGitResult({ ...notice, remoteProgress: 'fetching', timeoutStep: 'fetch' })
  expect(fetching.body).not.toContain('远程获取：已完成')
  expect(fetching.body).toContain('超时步骤：fetch')
  const success = renderGitResult({
    ...notice,
    status: 'success',
    remoteProgress: 'merged',
    errorCode: undefined,
  })
  expect(success.title).toBe('RCM Git 成功')
  expect(success.body).not.toContain('未确认完成')
})
