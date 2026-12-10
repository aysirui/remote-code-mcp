import { Injectable } from '@nestjs/common'

import { DeviceConnections } from '../connection/registry'

import { DeviceQueryRepository } from './query.repository'

/**
 * 业务用途：设备与工作区只读查询服务，为当前账号提供资源列表及实时在线状态。
 *
 * 主要职责：查询设备和工作区授权记录，组合在线状态、设备登记状态及本地权限策略。
 * 职责边界：数据查询由 DeviceQueryRepository 负责，实时在线状态来自 DeviceConnections；不负责配对、授权变更或 RPC 执行。
 * 安全约束：所有查询限定所属账号，返回工作区信息时不暴露 Runtime 本地绝对路径。
 */
@Injectable()
export class DeviceQueryService {
  constructor(
    private readonly repository: DeviceQueryRepository,
    private readonly connections: DeviceConnections,
  ) {}
  /** 返回账号名下设备及在线状态，保留设备登记状态。 */
  async listDevices(userId: string) {
    const devices = await this.repository.listDevices(userId)
    return devices.map((device) => ({
      id: device.id,
      name: device.name,
      online: this.connections.isOnline(device.id),
      status: device.status,
    }))
  }

  /** 返回账号名下工作区及本地同步策略，不暴露 Runtime 绝对路径。 */
  async listWorkspaces(userId: string) {
    const workspaces = await this.repository.listWorkspaces(userId)
    return workspaces.map((workspace) => ({
      workspaceId: workspace.id,
      name: workspace.name,
      deviceId: workspace.deviceId,

      enabled: workspace.localEnabled,
      policies: {
        fileRead: workspace.localFileReadPolicy,
        fileWrite: workspace.localFileWritePolicy,
        gitRead: workspace.localGitReadPolicy,
        gitWrite: workspace.localGitWritePolicy,
        command: workspace.localCommandPolicy,
      },
      online: this.connections.isOnline(workspace.deviceId),
    }))
  }
}
