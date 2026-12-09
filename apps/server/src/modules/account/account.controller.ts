import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Req,
} from '@nestjs/common'

import type { Request } from 'express'

import { csrf } from '../../common/http-security'
import { parsePagination } from '../../common/pagination'
import { Identity } from '../core/identity'
import { ApprovalChannelService } from '../device/approval-channel.service'

import { AccountService } from './account.service'

/** 拒绝未知渠道，避免把外部输入作为适配器或数据库标识。 */
function approvalChannel(value: string) {
  if (value === 'feishu' || value === 'wecom' || value === 'dingtalk') return value
  throw new BadRequestException('不支持的审批通知渠道')
}

/** 当前登录用户的设备、工作区、OAuth 授权与个人操作记录接口。 */
@Controller('api')
export class AccountController {
  /** 通过 NestJS 注入业务服务，不在 Controller 中手动创建实例。 */
  constructor(
    private readonly id: Identity,
    private readonly account: AccountService,
    private readonly channels: ApprovalChannelService,
  ) {}

  /** 当前账号默认运行配置。 */
  @Get('me/settings') async settings(@Req() req: Request) {
    return this.account.settings((await this.id.requireUser(req)).id)
  }

  /** 替换用户默认覆盖项。 */
  @Patch('me/settings') async saveSettings(@Req() req: Request, @Body() body: unknown) {
    csrf(req)
    return this.account.saveSettings((await this.id.requireUser(req)).id, body)
  }

  /** 当前账号所属工作区的运行配置。 */
  @Get('me/workspaces/:id/settings') async workspaceSettings(
    @Req() req: Request,
    @Param('id') id: string,
  ) {
    return this.account.settings((await this.id.requireUser(req)).id, id)
  }

  /** 替换工作区覆盖项。 */
  @Patch('me/workspaces/:id/settings') async saveWorkspaceSettings(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    csrf(req)
    return this.account.saveSettings((await this.id.requireUser(req)).id, body, id)
  }

  /** 返回当前账号可配置的审批通知渠道。 */
  @Get('me/approval-channels') async approvalChannels(@Req() req: Request) {
    const user = await this.id.requireUser(req)
    return this.channels.status(user.id)
  }

  /** 已登录账号发起指定渠道的绑定。 */
  @Header('Cache-Control', 'no-store')
  @Post('me/approval-channels/:channel')
  async beginChannel(@Req() req: Request, @Param('channel') channel: string) {
    csrf(req)
    const user = await this.id.requireUser(req)
    return this.channels.begin(user.id, approvalChannel(channel))
  }

  /** 当前账号输入指定机器人返回的确认码。 */
  @Post('me/approval-channels/:channel/confirm') async confirmChannel(
    @Req() req: Request,
    @Param('channel') channel: string,
    @Body() body: { confirmation?: unknown },
  ) {
    csrf(req)
    const user = await this.id.requireUser(req)
    const confirmation = typeof body?.confirmation === 'string' ? body.confirmation.trim() : ''
    if (!/^[a-f0-9]{32}$/.test(confirmation)) throw new BadRequestException('确认码格式不正确')
    await this.channels.confirm(user.id, approvalChannel(channel), confirmation)
    return { bound: true }
  }

  /** 解除指定渠道的绑定及旧卡片的审批授权。 */
  @Delete('me/approval-channels/:channel') async unbindChannel(
    @Req() req: Request,
    @Param('channel') channel: string,
  ) {
    csrf(req)
    const user = await this.id.requireUser(req)
    await this.channels.unbind(user.id, approvalChannel(channel))
    return { bound: false }
  }

  /** 独立开关已绑定渠道，支持同时启用多个渠道。 */
  @Patch('me/approval-channels/:channel') async toggleChannel(
    @Req() req: Request,
    @Param('channel') channel: string,
    @Body() body: { enabled?: unknown },
  ) {
    csrf(req)
    const user = await this.id.requireUser(req)
    if (typeof body?.enabled !== 'boolean') throw new BadRequestException('请选择是否接收通知')
    await this.channels.setEnabled(user.id, approvalChannel(channel), body.enabled)
    return { enabled: body.enabled }
  }

  /** 仅返回当前用户自己的设备与在线状态。 */
  @Get('me/devices') async devices(@Req() req: Request) {
    const u = await this.id.requireUser(req)
    return this.account.devices(u.id)
  }

  @Get('me/devices/:id/notifications') async deviceNotifications(
    @Req() req: Request,
    @Param('id') id: string,
  ) {
    return this.account.deviceNotifications((await this.id.requireUser(req)).id, id)
  }

  @Patch('me/devices/:id/notifications') async saveDeviceNotifications(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: { enabled?: unknown },
  ) {
    csrf(req)
    return this.account.saveDeviceNotifications(
      (await this.id.requireUser(req)).id,
      id,
      body?.enabled,
    )
  }

  /** 仅允许用户修改自己设备的名称。 */
  @Patch('me/devices/:id') async rename(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() b: { name?: unknown },
  ) {
    csrf(req)
    const u = await this.id.requireUser(req)
    return this.account.renameDevice(u.id, id, b.name)
  }

  /** 撤销用户自己的设备和全部设备凭据，并断开连接。 */
  @Delete('me/devices/:id') async revoke(@Req() req: Request, @Param('id') id: string) {
    csrf(req)
    const u = await this.id.requireUser(req)
    return this.account.revokeDevice(u.id, id)
  }

  /** 展示 Runtime 同步的工作区权限与策略，不包含本地目录信息。 */
  @Get('me/workspaces') async workspaces(@Req() req: Request) {
    const u = await this.id.requireUser(req)
    return this.account.workspaces(u.id)
  }

  /** 仅允许当前用户撤销自己的远程工作区授权，不影响本地目录。 */
  @Delete('me/workspaces/:id') async revokeWorkspace(@Req() req: Request, @Param('id') id: string) {
    csrf(req)
    const u = await this.id.requireUser(req)
    return this.account.revokeWorkspace(u.id, id)
  }

  /** 持久授权关系不随 Access Token 到期而消失。 */
  @Get('me/oauth-grants') async oauthGrants(@Req() req: Request) {
    const u = await this.id.requireUser(req)
    return this.account.oauthGrants(u.id)
  }

  /** 撤销授权、所有 Access Tokens 和所有 Refresh Token family。 */
  @Delete('me/oauth-grants/:clientId') async revokeOauth(
    @Req() req: Request,
    @Param('clientId') clientId: string,
  ) {
    csrf(req)
    const u = await this.id.requireUser(req)
    return this.account.revokeOauth(u.id, clientId)
  }

  /** 当前用户自己的 MCP 工具执行记录，包含元数据及脱敏命令摘要。 */
  @Get('me/operation-logs') async operationLogs(@Req() req: Request) {
    const u = await this.id.requireUser(req)
    return this.account.operationLogs(u.id, parsePagination(req.query))
  }
}
