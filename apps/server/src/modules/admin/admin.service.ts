import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'

import { SecurityAuditService } from '../audit/security/security.service'
import { DeviceConnections } from '../device/connection/registry'

import { AdminRepository } from './admin.repository'

/**
 * 业务用途：平台管理服务，为管理员提供平台资源管理与运行概览。
 *
 * 主要职责：查询用户、设备及系统概览，编排账号状态变更、设备撤销、断连和安全审计。
 * 职责边界：数据库访问交由 AdminRepository，实时连接和安全审计由各自领域处理。
 * 安全约束：管理操作限定管理员权限范围，涉及账号状态或设备授权变更时记录安全事件。
 */
@Injectable()
export class AdminService {
  constructor(
    private readonly securityAudit: SecurityAuditService,
    private readonly connections: DeviceConnections,
    private readonly repository: AdminRepository,
  ) {}

  /** 管理员用户列表仅返回必要的公开摘要字段。 */
  async users(paging?: { page: number; pageSize: number; offset: number }) {
    return this.repository.users(paging)
  }

  /** 保留未分页数组和分页对象两种兼容响应形式。 */
  async devices(paging?: { page: number; pageSize: number; offset: number }) {
    const result = await this.repository.devices(paging)
    if (Array.isArray(result))
      return result.map((d) => ({ ...d, online: this.connections.isOnline(d.id) }))
    return {
      ...result,
      items: result.items.map((d) => ({ ...d, online: this.connections.isOnline(d.id) })),
    }
  }

  /** 审计记录不包含 MCP 对话或工具参数。 */
  async securityAudits(paging?: { page: number; pageSize: number; offset: number }) {
    return this.securityAudit.list(paging)
  }

  /** 组合持久化数量和实时在线设备数量。 */
  async overview() {
    const { users, devices, workspaces } = await this.repository.overview()
    return {
      users: users.length,
      devices: devices.length,
      online: devices.filter((d) => this.connections.isOnline(d.id)).length,
      workspaces: workspaces.length,
    }
  }
  /** 修改用户状态前校验角色边界，禁用时撤销凭据并断开在线设备。 */
  async changeUserStatus(actor: { id: string; role: string }, target: string, status: unknown) {
    if (actor.id === target) throw new ForbiddenException('Cannot disable self')
    if (status !== 'active' && status !== 'disabled') throw new BadRequestException()
    const old = await this.repository.userById(target)
    if (
      !old ||
      old.role === 'super_admin' ||
      (old.role === 'admin' && actor.role !== 'super_admin')
    )
      throw new ForbiddenException()
    // 先提交数据库事务，再断开在线设备；事务失败不得提前执行断连副作用。
    const deviceIds = await this.repository.updateUserStatus(target, status)
    for (const deviceId of deviceIds) this.connections.disconnect(deviceId)
    await this.securityAudit.record({
      actorType: 'admin',
      actorId: actor.id,
      eventType: 'user.status.change',
      resourceType: 'user',
      resourceId: target,
      result: 'success',
    })
    return { ok: true }
  }

  /** 管理员撤销设备凭据、断开连接并写入安全审计。 */
  async revokeDevice(actorId: string, deviceId: string) {
    const device = await this.repository.deviceById(deviceId)
    if (!device) throw new NotFoundException()
    // 事务内复查失败不能误报成功，更不能断开其他用户的设备。
    if (!(await this.repository.revokeDevice(deviceId))) throw new NotFoundException()
    this.connections.disconnect(deviceId)
    await this.securityAudit.record({
      actorType: 'admin',
      actorId,
      eventType: 'device.revoke',
      resourceType: 'device',
      resourceId: deviceId,
      result: 'success',
    })
    return { ok: true }
  }
}
