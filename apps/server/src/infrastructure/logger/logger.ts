import { inspect } from 'node:util'

import { ConsoleLogger, type LogLevel } from '@nestjs/common'

import type { Env } from '../../config/env'

const levels: LogLevel[] = ['verbose', 'debug', 'log', 'warn', 'error', 'fatal']
const colors: Record<LogLevel, number> = {
  verbose: 36,
  debug: 35,
  log: 32,
  warn: 33,
  error: 31,
  fatal: 91,
}

/** Server 统一控制台日志，保留 Nest 的级别过滤和上下文解析，仅替换输出格式。 */
export class ServerLogger extends ConsoleLogger {
  constructor(private readonly config: Env['logging']) {
    super({
      logLevels: levels.slice(levels.indexOf(config.level === 'info' ? 'log' : config.level)),
    })
  }

  /** 将可信业务元数据格式化为单行；转义控制字符，防止外部输入伪造日志行或颜色。 */
  private value(value: unknown): string {
    if (typeof value === 'string') {
      return /^[\w./:@+-]+$/.test(value)
        ? value
        : JSON.stringify(value).replace(
            /[\x7f-\x9f]/g,
            (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
          )
    }
    return inspect(value, {
      colors: false,
      compact: true,
      breakLength: Infinity,
      customInspect: false,
    }).replace(
      // eslint-disable-next-line no-control-regex -- 转义终端控制字符以防日志注入。
      /[\x00-\x1f\x7f-\x9f]/g,
      (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
    )
  }

  /** 输出到 Docker 标准流：错误和致命错误写 stderr，其他写 stdout。 */
  protected override printMessages(
    messages: unknown[],
    context = '',
    level: LogLevel = 'log',
    writeStreamType?: 'stdout' | 'stderr',
  ): void {
    const paint = (value: string, color: number) =>
      this.config.colors ? `\x1b[${color}m${value}\x1b[0m` : value
    const label = level === 'log' ? 'INFO' : level.toUpperCase()
    const stream =
      process[writeStreamType ?? (level === 'error' || level === 'fatal' ? 'stderr' : 'stdout')]
    for (const message of messages) {
      const timestamp = new Date().toISOString()
      const fields =
        message &&
        typeof message === 'object' &&
        Object.getPrototypeOf(message) === Object.prototype
          ? (message as Record<string, unknown>)
          : message instanceof Error
            ? { errorType: message.name }
            : { message: typeof message === 'string' ? message : this.value(message) }
      if (this.config.format === 'json') {
        stream.write(
          JSON.stringify({ ...fields, timestamp, level: label.toLowerCase(), context }) + '\n',
        )
        continue
      }
      const { event, message: body, ...rest } = fields
      const detail = Object.entries(rest)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => `${this.value(key)}=${this.value(value)}`)
        .join(' ')
      const headline = [event, body]
        .filter((value) => value !== undefined)
        .map((value) =>
          typeof value === 'string'
            ? value.replace(
                // eslint-disable-next-line no-control-regex -- 禁止消息正文插入终端控制字符。
                /[\x00-\x1f\x7f-\x9f]/g,
                (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
              )
            : this.value(value),
        )
        .join(' ')
      stream.write(
        [
          paint(timestamp, 90),
          paint(label.padEnd(7), colors[level]),
          paint(`[${this.value(context || 'Server')}]`, 34),
          headline,
          detail,
        ]
          .filter(Boolean)
          .join(' ') + '\n',
      )
    }
  }

  /** Nest 异常堆栈可能包含 SQL、凭据或路径；不额外输出原始堆栈。 */
  protected override printStackTrace(): void {}
}
