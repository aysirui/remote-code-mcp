import { WebSocket } from 'ws'

import type { DeviceConnections } from '../../connection/registry'
import type { DeviceNotifications } from '../../notifications/notification.service'
import type { WorkspaceSynchronizationService } from '../../workspace/synchronization.service'

export async function handleHello(
  synchronization: WorkspaceSynchronizationService,
  connections: DeviceConnections,
  notifications: DeviceNotifications,
  deviceId: string,
  ws: WebSocket,
  m: object,
) {
  const revokedIds = await synchronization.synchronize(deviceId, m, () =>
    connections.isCurrent(deviceId, ws),
  )
  // 校验失败不发送空撤销列表，避免 Runtime 将失败误认为同步成功。
  if (
    revokedIds !== null &&
    connections.isCurrent(deviceId, ws) &&
    ws.readyState === WebSocket.OPEN
  ) {
    ws.send(JSON.stringify({ kind: 'workspace-revocations', ids: [...revokedIds] }))
    await notifications.hello(
      deviceId,
      ws,
      'notifications' in m ? m.notifications : undefined,
      () => connections.isCurrent(deviceId, ws),
    )
  }
}
