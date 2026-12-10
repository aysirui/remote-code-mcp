import { Injectable } from '@nestjs/common'

import { hash } from '../../../common/security'

import { DeviceAuthenticationRepository } from './authentication.repository'

/**
 * 业务用途：设备连接认证服务，为 Runtime 建立可信 WebSocket 连接提供身份校验。
 *
 * 主要职责：校验设备握手令牌、设备登记状态及所属账号状态。
 * 职责边界：设备认证数据由 DeviceAuthenticationRepository 查询；连接注册、心跳和消息处理由连接及通信组件负责。
 * 安全约束：仅认可有效设备凭据及允许连接的账号、设备状态，不记录原始凭据。
 */
@Injectable()
export class DeviceAuthenticationService {
  constructor(private readonly repository: DeviceAuthenticationRepository) {}

  async authenticate(authorization: string): Promise<string> {
    const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : ''
    if (!token) throw new Error('No token')
    const credential = await this.repository.credential(hash(token))
    if (!credential || credential.revokedAt) throw new Error('Credential revoked')
    const device = await this.repository.device(credential.deviceId)
    if (!device || device.status !== 'active') throw new Error('Device revoked')
    const owner = await this.repository.owner(device.userId)
    if (!owner || owner.status !== 'active') throw new Error('Account suspended')
    return device.id
  }
}
