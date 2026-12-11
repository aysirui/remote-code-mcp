import { validateDelayedResult, validateResult } from './manual/windows-callback'

const pipe = '\\\\.\\pipe\\notifier-test'
const notificationId = 123
const rawUtf16LE =
  'action=buttonClicked;notificationId=123;pipe=' + pipe + ';button=批准;version=0.9.1;'
const valid = {
  exit: { code: 4, signal: null, atMs: 1000 },
  pipeConnections: 1,
  rawUtf16LE,
  notificationId,
  pipe,
  expectedButton: '批准',
}

test('底层诊断仅在退出码、中文按钮、动作、通知 ID 和管道均匹配时通过', () => {
  expect(validateResult(valid)).toEqual({ passed: true, failures: [] })
  for (const button of ['拒绝', '查看详情']) {
    expect(
      validateResult({
        ...valid,
        expectedButton: button,
        rawUtf16LE: rawUtf16LE.replace('批准', button),
      }).passed,
    ).toBe(true)
  }
  expect(validateResult({ ...valid, rawUtf16LE: '' }).passed).toBe(false)
  expect(validateResult({ ...valid, pipeConnections: 0 }).passed).toBe(false)
  expect(validateResult({ ...valid, expectedButton: '拒绝' }).passed).toBe(false)
  expect(validateResult({ ...valid, notificationId: 124 }).passed).toBe(false)
  expect(validateResult({ ...valid, pipe: 'other' }).passed).toBe(false)
  expect(validateResult({ ...valid, rawUtf16LE: rawUtf16LE + 'button=拒绝;' }).passed).toBe(false)
  expect(validateResult({ ...valid, exit: { ...valid.exit, code: 3 } }).passed).toBe(false)
  expect(
    validateResult({ ...valid, rawUtf16LE: rawUtf16LE.replace('buttonClicked', 'timedout') })
      .passed,
  ).toBe(false)
})

test('延迟实验要求原始进程超时退出后收到匹配的独立按钮事件', () => {
  const result = { ...valid, exit: { code: 3, signal: null, atMs: 25000 } }
  const timeout = {
    atMs: 24990,
    rawUtf16LE: rawUtf16LE.replace('buttonClicked', 'timedout').replace('button=批准;', ''),
  }
  const late = { atMs: 31000, rawUtf16LE }
  expect(validateDelayedResult(result, [timeout, late], 120000)).toEqual({
    passed: true,
    failures: [],
    matched: late,
  })
  expect(validateDelayedResult(result, [timeout], 120000).passed).toBe(false)
  expect(validateDelayedResult(result, [timeout, { ...late, atMs: 24999 }], 120000).passed).toBe(
    false,
  )
  expect(validateDelayedResult(result, [timeout, { ...late, atMs: 120001 }], 120000).passed).toBe(
    false,
  )
  expect(
    validateDelayedResult(
      result,
      [timeout, { ...late, rawUtf16LE: rawUtf16LE.replace('button=批准', 'button=拒绝') }],
      120000,
    ).passed,
  ).toBe(false)
  expect(
    validateDelayedResult(
      result,
      [
        timeout,
        { ...late, rawUtf16LE: rawUtf16LE.replace('notificationId=123', 'notificationId=124') },
      ],
      120000,
    ).passed,
  ).toBe(false)
  expect(validateDelayedResult(valid, [timeout, late], 120000).passed).toBe(false)
})
