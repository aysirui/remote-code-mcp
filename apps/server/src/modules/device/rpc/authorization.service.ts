import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common'

import { effectiveOperationPolicy, resolveRuntimeSettings, type RpcRequest } from '@rcm/protocol'

import { RpcAuthorizationRepository } from './authorization.repository'

/**
 * 业务用途：设备 RPC 授权服务，为远程工具调用提供 Server 侧授权判定和运行配置。
 *
 * 主要职责：校验账号与工作区归属、启用状态、操作策略及设备状态，解析有效运行配置。
 * 职责边界：授权数据由 RpcAuthorizationRepository 查询，本机审批、安全规则和工具执行由 Runtime 负责。
 * 安全约束：不允许跨账号访问、已撤销授权或被禁止的操作；Server 授权不能替代 Runtime 校验。
 */
@Injectable()
export class RpcAuthorizationService {
  constructor(private readonly repository: RpcAuthorizationRepository) {}

  async authorize(userId: string, workspaceId: string, operation: RpcRequest['operation']) {
    const workspace = await this.repository.workspace(userId, workspaceId)
    if (!workspace) throw new NotFoundException('WORKSPACE_NOT_FOUND')
    const policy = effectiveOperationPolicy(
      {
        fileRead: workspace.localFileReadPolicy,
        fileWrite: workspace.localFileWritePolicy,
        gitRead: workspace.localGitReadPolicy,
        gitWrite: workspace.localGitWritePolicy,
        command: workspace.localCommandPolicy,
      },
      operation,
    )
    if (policy !== 'allow' && policy !== 'approval')
      throw new ForbiddenException('PERMISSION_DENIED')
    const device = await this.repository.device(userId, workspace.deviceId)
    if (!device || device.status !== 'active') throw new ForbiddenException('DEVICE_REVOKED')
    const user = await this.repository.userSettings(userId)
    return {
      id: device.id,
      name: device.name,
      workspaceName: workspace.name,
      settings: resolveRuntimeSettings(user?.settings, workspace.settings),
    }
  }
}
