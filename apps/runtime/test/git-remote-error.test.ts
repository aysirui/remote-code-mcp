import { rpcPublicErrorCode } from '@rcm/protocol'

import { runRemote } from '../src/operations/git/tools/remote/remote-error'

test.each([
  ['Permission denied (publickey).', '', 'GIT_REMOTE_AUTH_FAILED'],
  ['Host key verification failed.', '', 'GIT_REMOTE_HOST_KEY_FAILED'],
  ['ssh: Could not resolve hostname example.invalid', '', 'GIT_REMOTE_NETWORK_FAILED'],
  ['remote: Repository not found.', '', 'GIT_REMOTE_NOT_FOUND'],
  ['', '!\tHEAD:refs/heads/main\t[rejected] (fetch first)', 'GIT_NON_FAST_FORWARD'],
  ['', '!\tHEAD:refs/heads/main\t[remote rejected] (hook declined)', 'GIT_REMOTE_REJECTED'],
  ['unrecognized failure', '', 'GIT_OPERATION_FAILED'],
])('Git 远程失败使用稳定错误码 %s %s', async (stderr, stdout, code) => {
  const native = Object.assign(Error('local-only-details'), { code: 128, stderr, stdout })
  try {
    await runRemote(async () => {
      throw native
    })
    throw Error('expected remote failure')
  } catch (error) {
    expect(error).toMatchObject({
      message: code,
      cause: native,
      diagnostic: [stderr, stdout].filter(Boolean).join('\n'),
    })
    expect(rpcPublicErrorCode((error as Error).message)).toBe(code)
  }
})

test('已有安全、状态和超时错误不重新分类，正常结果保持不变', async () => {
  const error = Error('GIT_OPERATION_TIMEOUT')
  await expect(
    runRemote(async () => {
      throw error
    }),
  ).rejects.toBe(error)
  await expect(runRemote(async () => 'success')).resolves.toBe('success')
})
