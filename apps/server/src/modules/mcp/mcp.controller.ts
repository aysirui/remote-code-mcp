import { All, Controller, Delete, Get, Logger, Param, Post, Put, Req, Res } from '@nestjs/common'

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { Request, Response } from 'express'

import { env } from '../../config/env'
import { Resource } from '../../infrastructure/resource/resource'
import { DeviceConnections } from '../device/connection/registry'
import { FileTransferService } from '../device/file-transfer/file-transfer.service'
import { DeviceQueryService } from '../device/query/query.service'
import { DeviceRpcService } from '../device/rpc/rpc.service'
import { OAuthService } from '../oauth/oauth.service'
import { TaskResultService } from '../task/task-result.service'

import { registerMcpTools } from './mcp-tools'

/** MCP HTTP 入口：/mcp 处理协议请求，/mcp/files 下处理原文件流；代理须保留原始路径。 */
@Controller('mcp')
export class McpController {
  constructor(
    private readonly oauth: OAuthService,
    private readonly rpc: DeviceRpcService,
    private readonly connections: DeviceConnections,
    private readonly transfers: FileTransferService,
    private readonly deviceQuery: DeviceQueryService,
    private readonly resource: Resource,
    private readonly taskResults: TaskResultService,
  ) {}

  /** 当前采用无会话 HTTP 传输，GET 与 DELETE 不支持。 */
  @Get()
  get(@Res() res: Response) {
    return res.status(405).end()
  }

  @Delete()
  delete(@Res() res: Response) {
    return res.status(405).end()
  }

  /** MCP 工具调用校验 OAuth 凭据，文件地址按签发时的授权领取。 */
  private async authenticate(req: Request, res: Response) {
    const bearer = req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice(7)
      : ''
    if (!bearer) {
      res.set(
        'WWW-Authenticate',
        `Bearer resource_metadata="${env.publicUrl}/.well-known/oauth-protected-resource"`,
      )
      res.status(401).json({ error: 'unauthorized' })
      return
    }
    try {
      return await this.oauth.token(bearer)
    } catch {
      // 过期、撤销或无效 Token 的 401 也必须携带 Bearer challenge，供客户端刷新或重新发现授权。
      res.set(
        'WWW-Authenticate',
        `Bearer error="invalid_token", resource_metadata="${env.publicUrl}/.well-known/oauth-protected-resource"`,
      )
      res.status(401).json({ error: 'invalid_token' })
    }
  }

  /** 凭 id 领取一次性下载，传输层复查签发授权后返回原始字节。 */
  @Get('files/:id')
  async downloadFile(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    await this.transfers.client(id, req, res)
  }

  /** 凭一次性地址领取上传，复查签发授权后消费请求中的原始字节。 */
  @Put('files/:id')
  async uploadFile(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    await this.transfers.client(id, req, res)
  }

  /** 设备使用由已授权 RPC 单独下发的一次性凭证接入对应原文件流。 */
  @All('files/:id/device')
  async deviceFile(@Param('id') id: string, @Req() req: Request, @Res() res: Response) {
    await this.transfers.device(id, req, res)
  }

  /** 每次已认证请求独立创建 MCP Server 和 Transport，避免跨客户端状态共享。 */
  @Post()
  async post(@Req() req: Request, @Res() res: Response) {
    const user = await this.authenticate(req, res)
    if (!user) return
    const server = new McpServer({ name: 'remote-code-mcp', version: '0.1.0' })
    const { id, clientId, tokenHash } = user
    registerMcpTools(
      server,
      { rpc: this.rpc, connections: this.connections, transfers: this.transfers },
      this.deviceQuery,
      id,
      clientId,
      async () => {
        await this.oauth.tokenByHash(tokenHash)
      },
      this.resource,
      this.taskResults,
    )
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    // 监听必须在处理请求前注册：同步结束的响应也要释放本次 MCP 资源。
    // close 事件同时覆盖客户端中断连接，且清理只执行一次。
    let closed = false
    const cleanup = () => {
      if (closed) return
      closed = true
      void Promise.allSettled([transport.close(), server.close()])
    }
    res.once('finish', cleanup)
    res.once('close', cleanup)
    try {
      await server.connect(transport)
      await transport.handleRequest(req, res, req.body)
    } catch (error) {
      Logger.error(
        {
          event: 'mcp.handler_failed',
          requestId: res.getHeader('X-Request-Id'),
          errorType: error instanceof Error ? error.name : 'UnknownError',
        },
        McpController.name,
      )
      if (!res.headersSent)
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal server error' },
          id: null,
        })
    } finally {
      if (res.writableEnded || res.destroyed) cleanup()
    }
  }
}
