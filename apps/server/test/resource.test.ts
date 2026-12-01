import { readFileSync } from 'node:fs'
import path from 'node:path'
import { Resource } from '../src/infrastructure/resource/resource'

describe('Server 内置资源', () => {
  const name = 'oauth/logo.svg'
  const root = path.resolve(__dirname, '../assets')

  test('按资源根目录定位并读取实际发布资源', () => {
    const resource = new Resource()
    const bytes = readFileSync(path.join(root, name))
    expect(resource.resolve(name)).toBe(path.join(root, name))
    expect(resource.text(name)).toBe(bytes.toString('utf8'))
    expect(resource.buffer(name)).toEqual(bytes)
    expect(resource.base64(name)).toBe(bytes.toString('base64'))
    expect(resource.dataUrl(name, 'image/svg+xml')).toBe(
      'data:image/svg+xml;base64,' + bytes.toString('base64'),
    )
  })

  test('资源缓存共享原始内容，返回的 Buffer 不会污染缓存', () => {
    const resource = new Resource()
    const original = resource.text(name)
    resource.buffer(name).fill(0)
    expect(resource.text(name)).toBe(original)
    resource.clear(name)
    expect(resource.text(name)).toBe(original)
    resource.clear()
    expect(resource.text(name)).toBe(original)
  })

  test('同一资源只读取一次，清理缓存后重新读取', () => {
    const fs = require('node:fs') as typeof import('node:fs')
    const resource = new Resource()
    const spy = jest.spyOn(fs, 'readFileSync')
    try {
      resource.text(name)
      resource.base64('oauth/./logo.svg')
      expect(spy).toHaveBeenCalledTimes(1)
      resource.clear(name)
      resource.text(name)
      expect(spy).toHaveBeenCalledTimes(2)
      resource.clear()
      resource.text(name)
      expect(spy).toHaveBeenCalledTimes(3)
    } finally {
      spy.mockRestore()
    }
  })

  test('JSON 解析由资源类提供，业务结构由调用方校验', () => {
    const resource = new Resource()
    const spy = jest.spyOn(resource, 'text').mockReturnValue('{"enabled":true}')
    expect(resource.json<{ enabled: boolean }>('config.json')).toEqual({ enabled: true })
    spy.mockReturnValue('invalid')
    expect(() => resource.json('config.json')).toThrow(SyntaxError)
  })

  test('拒绝越界、绝对路径及根目录，缺失资源不静默回退', () => {
    const resource = new Resource()
    for (const invalid of [
      '../package.json',
      'oauth/../../package.json',
      '',
      root,
      path.join(root, name),
    ]) {
      expect(() => resource.resolve(invalid)).toThrow('无效的资源路径')
    }
    expect(() => resource.text('missing-resource.html')).toThrow()
  })
})
