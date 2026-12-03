import { Env } from '../src/config/env'
import { ServerLogger } from '../src/infrastructure/logger/logger'

describe('Server 控制台日志', () => {
  let stdout: jest.SpyInstance
  let stderr: jest.SpyInstance

  beforeEach(() => {
    stdout = jest.spyOn(process.stdout, 'write').mockReturnValue(true)
    stderr = jest.spyOn(process.stderr, 'write').mockReturnValue(true)
  })

  afterEach(() => {
    stdout.mockRestore()
    stderr.mockRestore()
  })

  test('默认使用彩色单行文本，输出事件和字段并省略未定义值', () => {
    const logger = new ServerLogger(new Env({}, []).logging)
    logger.log({ event: 'rpc.completed', durationMs: 81, errorCode: undefined }, 'DeviceHub')
    const line = stdout.mock.calls[0][0] as string
    expect(line).toContain('\x1b[32mINFO')
    expect(line).toContain('\x1b[34m[DeviceHub]')
    expect(line).toContain('rpc.completed durationMs=81')
    expect(line).not.toContain('errorCode')
    expect(line.split('\n')).toHaveLength(2)
  })

  test('最低级别过滤正常日志，错误输出 stderr，关闭颜色后没有 ANSI', () => {
    const logger = new ServerLogger(new Env({ LOG_LEVEL: 'warn', LOG_COLORS: 'false' }, []).logging)
    logger.debug('hidden')
    logger.log('hidden')
    logger.warn('warning', 'Server')
    logger.error({ event: 'failed' }, 'Server')
    expect(stdout).toHaveBeenCalledTimes(1)
    expect(stderr).toHaveBeenCalledTimes(1)
    expect(stdout.mock.calls[0][0]).toContain('WARN')
    expect(stderr.mock.calls[0][0]).toContain('ERROR')
    expect(stdout.mock.calls[0][0]).not.toContain('\x1b')
  })

  test('JSON 模式无颜色，保留事件字段、级别和上下文', () => {
    const logger = new ServerLogger(new Env({ LOG_FORMAT: 'json', LOG_LEVEL: 'debug' }, []).logging)
    logger.debug({ event: 'rpc.dispatched', timeoutMs: 10000 }, 'DeviceHub')
    const entry = JSON.parse(stdout.mock.calls[0][0])
    expect(entry).toMatchObject({
      event: 'rpc.dispatched',
      timeoutMs: 10000,
      level: 'debug',
      context: 'DeviceHub',
    })
    expect(entry.timestamp).toEqual(expect.any(String))
    expect(stdout.mock.calls[0][0]).not.toContain('\x1b')
  })

  test('外部文本中的换行与 ANSI 控制字符不能伪造日志，原始异常正文不输出', () => {
    const logger = new ServerLogger(new Env({ LOG_COLORS: 'false' }, []).logging)
    logger.warn({ event: 'rejected', clientName: 'test\n\x1b[31m' }, 'OAuth')
    logger.error(new Error('secret-sql'), 'Server')
    expect(stdout.mock.calls[0][0].split('\n')).toHaveLength(2)
    expect(stdout.mock.calls[0][0]).not.toContain('\x1b')
    expect(stderr.mock.calls[0][0]).not.toContain('secret-sql')
    expect(stderr.mock.calls[0][0]).toContain('errorType=Error')
  })
})

test('日志配置默认值与非法值校验', () => {
  expect(new Env({}, []).logging).toEqual({ level: 'info', colors: true, format: 'pretty' })
  expect(() => new Env({ LOG_LEVEL: 'trace' }, []).logging).toThrow('LOG_LEVEL')
  expect(() => new Env({ LOG_COLORS: 'yes' }, []).logging).toThrow('LOG_COLORS')
  expect(() => new Env({ LOG_FORMAT: 'xml' }, []).logging).toThrow('LOG_FORMAT')
})
