import { requestLocal } from '../web/src/api/http'
import { subscribeLocalEvents } from '../web/src/api/local-events'
import { useLocalSession } from '../web/src/composables/use-local-session'
import { LOCAL_AUTH_RECOVERY, LocalAuthorizationError } from '../web/src/local-auth'

const mockRequest = jest.fn()
jest.mock('axios', () => ({
  __esModule: true,
  default: {
    create: () => ({ request: (...args: unknown[]) => mockRequest(...args) }),
    isAxiosError: (error: unknown) => Boolean((error as { isAxiosError?: boolean })?.isAxiosError),
  },
}))
afterEach(() => {
  jest.useRealTimers()
  jest.restoreAllMocks()
  mockRequest.mockReset()
})

test('本地 API 401 给出终端快捷命令及非交互恢复步骤，其他错误保留原意', async () => {
  mockRequest.mockRejectedValueOnce({
    isAxiosError: true,
    response: { status: 401, data: { error: 'unauthorized' } },
  })
  await expect(requestLocal('status', 'old-key')).rejects.toThrow(LocalAuthorizationError)
  mockRequest.mockRejectedValueOnce({
    isAxiosError: true,
    response: { status: 400, data: { error: '设备凭据无效' } },
  })
  await expect(requestLocal('unpair', 'valid-key')).rejects.toThrow('设备凭据无效')
  expect(LOCAL_AUTH_RECOVERY).toContain('输入 o')
  expect(LOCAL_AUTH_RECOVERY).toContain('输入 l')
  expect(LOCAL_AUTH_RECOVERY).toContain('重启 Runtime')
  expect(LOCAL_AUTH_RECOVERY).toContain('仅刷新旧页面无法恢复')
  expect(LOCAL_AUTH_RECOVERY).toContain('#token=')
})

test('缺少页面凭据时不发出请求，直接给出本地授权恢复说明', async () => {
  await expect(requestLocal('status', '')).rejects.toThrow(LocalAuthorizationError)
  expect(mockRequest).not.toHaveBeenCalled()
})

test('SSE 凭据失效后停止自动重试，只报告一次明确的授权错误', async () => {
  jest.useFakeTimers()
  const fetch = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(new Response(null, { status: 401 }))
  const onError = jest.fn()
  const onEvent = jest.fn()
  const stop = subscribeLocalEvents('old-key', onEvent, onError)
  try {
    await jest.advanceTimersByTimeAsync(10000)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0][0]).toBeInstanceOf(LocalAuthorizationError)
    expect(onEvent).not.toHaveBeenCalled()
  } finally {
    stop()
  }
})

test('普通网络故障仍会自动重连并接收快照，不误报为授权失效', async () => {
  jest.useFakeTimers()
  const fetch = jest
    .spyOn(globalThis, 'fetch')
    .mockRejectedValueOnce(Error('network unavailable'))
    .mockResolvedValue(new Response('event: status\ndata: {"online":true}\n\n', { status: 200 }))
  const onError = jest.fn()
  const onEvent = jest.fn()
  const stop = subscribeLocalEvents('valid-key', onEvent, onError)
  try {
    await jest.advanceTimersByTimeAsync(2000)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0][0]).not.toBeInstanceOf(LocalAuthorizationError)
    expect(onEvent).toHaveBeenCalledWith('status', { online: true })
  } finally {
    stop()
  }
})

function browserFixture(hash: string, saved = '') {
  const storage = new Map<string, string>(saved ? [['rcm_key', saved]] : [])
  const replaceState = jest.fn()
  const browser = {
    location: { hash, pathname: '/connection', search: '' },
    history: { replaceState },
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  } as unknown as Window
  return { browser, storage, replaceState }
}

async function settleLaunch() {
  for (let index = 0; index < 8; index++) await Promise.resolve()
}

test('初始一次性链接清除地址片段，通过 Bearer 交换后仅保存管理 Token', async () => {
  const f = browserFixture('#launch=one-time')
  mockRequest.mockResolvedValueOnce({ data: { token: 'new-key' } })
  const session = useLocalSession(f.browser)
  expect(session.launchPending.value).toBe(true)
  expect(f.replaceState).toHaveBeenCalledWith(null, '', '/connection')
  expect(mockRequest).toHaveBeenCalledWith(
    expect.objectContaining({
      url: 'launch',
      method: 'POST',
      headers: { Authorization: 'Bearer one-time' },
    }),
  )
  await settleLaunch()
  expect(session.token.value).toBe('new-key')
  expect(session.launchPending.value).toBe(false)
  expect(f.storage.get('rcm_key')).toBe('new-key')
})

test('同一标签页接受新链接，旧交换结果不得覆盖新会话', async () => {
  const f = browserFixture('', 'old-key')
  const session = useLocalSession(f.browser)
  let finishOld!: (value: unknown) => void
  mockRequest.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishOld = resolve
      }),
  )
  mockRequest.mockResolvedValueOnce({ data: { token: 'new-key' } })
  expect(session.acceptFragment('#launch=old-ticket')).toBe(true)
  expect(session.acceptFragment('#launch=new-ticket')).toBe(true)
  await settleLaunch()
  finishOld({ data: { token: 'stale-key' } })
  await settleLaunch()
  expect(session.token.value).toBe('new-key')
  expect(session.launchPending.value).toBe(false)
  expect(f.storage.get('rcm_key')).toBe('new-key')
  expect(session.acceptFragment('#other-anchor')).toBe(false)
})

test('过期链接不会清除已有会话，无会话时给出恢复提示', async () => {
  const f = browserFixture('', 'valid-key')
  const session = useLocalSession(f.browser)
  mockRequest.mockRejectedValueOnce(new Error('expired'))
  session.acceptFragment('#launch=expired')
  await settleLaunch()
  expect(session.token.value).toBe('valid-key')
  expect(session.authorizationExpired.value).toBe(false)
  session.clear()
  mockRequest.mockRejectedValueOnce(new Error('expired'))
  session.acceptFragment('#launch=expired')
  await settleLaunch()
  expect(session.token.value).toBe('')
  expect(session.authorizationExpired.value).toBe(true)
  expect(session.launchPending.value).toBe(false)
})

test('非交互模式原有 Token 链接仍可恢复登录并清理地址', () => {
  const f = browserFixture('#token=current-key')
  const session = useLocalSession(f.browser)
  expect(session.token.value).toBe('current-key')
  expect(f.storage.get('rcm_key')).toBe('current-key')
  expect(f.replaceState).toHaveBeenCalledWith(null, '', '/connection')
  expect(mockRequest).not.toHaveBeenCalled()
})
