import { gitDeadline, gitRemaining, withGitTimeout } from '../src/operations/git/core/timeout'

test('Git 子进程共享截止时间并受 RPC 截止时间限制', () => {
  const clock = jest.spyOn(Date, 'now').mockReturnValue(10000)
  try {
    const deadline = gitDeadline(180000, 150000)
    expect(deadline).toBe(150000)
    clock.mockReturnValue(30000)
    expect(gitRemaining(deadline, 'fetch')).toBe(120000)
    clock.mockReturnValue(150000)
    expect(() => gitRemaining(deadline, 'merge')).toThrow('GIT_OPERATION_TIMEOUT')
  } finally {
    clock.mockRestore()
  }
})

test('原生进程超时包含子命令，但输出限制和普通错误保持原样', async () => {
  const error = Object.assign(Error('process killed'), { killed: true, code: null })
  await expect(
    withGitTimeout('fetch', async () => {
      throw error
    }),
  ).rejects.toMatchObject({
    message: 'GIT_OPERATION_TIMEOUT',
    step: 'fetch',
    cause: error,
  })
  const limit = Object.assign(Error('output limit'), {
    killed: true,
    code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
  })
  await expect(
    withGitTimeout('diff', async () => {
      throw limit
    }),
  ).rejects.toBe(limit)
  const failure = Error('GIT_STATE_CHANGED_DURING_APPROVAL')
  await expect(
    withGitTimeout('merge', async () => {
      throw failure
    }),
  ).rejects.toBe(failure)
})
