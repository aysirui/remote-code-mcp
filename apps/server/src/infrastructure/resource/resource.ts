import { readFileSync } from 'node:fs'
import path from 'node:path'

import { Injectable } from '@nestjs/common'

/** 统一加载随 Server 部署的可信内置资源，不用于用户上传或工作区文件。 */
@Injectable()
export class Resource {
  /** 源码与编译产物层级一致，不依赖进程工作目录。 */
  private readonly root = path.resolve(__dirname, '../../../assets')

  /** 按绝对路径缓存原始字节，整个 Server 进程共享。 */
  private readonly cache = new Map<string, Buffer>()

  /** 将资源根目录相对路径解析为绝对路径，拒绝目录越界和绝对路径。 */
  resolve(name: string): string {
    const filename = path.resolve(this.root, name)
    const relative = path.relative(this.root, filename)
    if (
      path.isAbsolute(name) ||
      !relative ||
      relative === '..' ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      throw new Error(`无效的资源路径：${name}`)
    }
    return filename
  }

  /** 首次访问时读取内置文件，失败直接抛出且不缓存。 */
  private load(name: string): Buffer {
    const filename = this.resolve(name)
    let content = this.cache.get(filename)
    if (!content) {
      content = readFileSync(filename)
      this.cache.set(filename, content)
    }
    return content
  }

  /** 返回二进制资源副本，避免调用方修改共享缓存。 */
  buffer(name: string): Buffer {
    return Buffer.from(this.load(name))
  }

  /** 返回 UTF-8 文本资源。 */
  text(name: string): string {
    return this.load(name).toString('utf8')
  }

  /** 解析 JSON 资源；业务结构校验由调用方负责。 */
  json<T = unknown>(name: string): T {
    return JSON.parse(this.text(name)) as T
  }

  /** 返回资源的 Base64 编码。 */
  base64(name: string): string {
    return this.load(name).toString('base64')
  }

  /** 根据调用方指定的媒体类型生成 Data URL。 */
  dataUrl(name: string, mimeType: string): string {
    return `data:${mimeType};base64,${this.base64(name)}`
  }

  /** 清除指定资源的缓存；不传路径时清除全部缓存。 */
  clear(name?: string): void {
    if (name === undefined) {
      this.cache.clear()
    } else {
      this.cache.delete(this.resolve(name))
    }
  }
}
