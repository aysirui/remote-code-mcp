import { Injectable } from '@nestjs/common'

import { HelloSchema } from '@rcm/protocol'

import { WorkspaceSynchronizationRepository } from './synchronization.repository'

/**
 * 业务用途：工作区授权同步服务，将 Runtime 上报的 hello 快照与 Server 的授权状态合并。
 *
 * 主要职责：同步设备工作区及本地权限策略，协调快照更新与服务端撤销状态。
 * 职责边界：数据持久化及事务由 WorkspaceSynchronizationRepository 负责，连接有效性由 DeviceConnections 提供。
 * 安全约束：仅处理有效连接的授权快照；撤销墓碑优先于 Runtime 的旧授权。
 */
@Injectable()
export class WorkspaceSynchronizationService {
  constructor(private readonly repository: WorkspaceSynchronizationRepository) {}

  async synchronize(
    deviceId: string,
    message: unknown,
    isCurrent: () => boolean,
  ): Promise<Set<string> | null> {
    const h = HelloSchema.parse(message)
    const d = await this.repository.device(deviceId)
    // 已撤销设备或被替换的连接不得继续同步工作区，避免迟到的 hello 恢复旧权限。
    if (!d || d.status !== 'active' || !isCurrent()) return null
    const owner = await this.repository.owner(d.userId)
    if (!owner || owner.status !== 'active' || !isCurrent()) return null
    return this.repository.synchronize(deviceId, d.userId, h, isCurrent)
  }
}
