import type { NotificationButton, NotificationEvent } from '../../core/types'

import type { NativeCallback } from './types'

/** Windows 原生按钮名称按当前通知的标签匹配；正文点击不等于按钮点击。 */
export function decodeEvent(
  platform: NodeJS.Platform,
  response: unknown,
  metadata: Parameters<NativeCallback>[2],
  buttons: NotificationButton[],
): NotificationEvent {
  const normalize = (value: unknown) => {
    if (typeof value !== 'string') return undefined
    let label = value.trim()
    while (label.endsWith('\u0000')) label = label.slice(0, -1).trimEnd()
    return platform === 'win32' ? label.toLowerCase() : label
  }
  const match = (value: unknown) =>
    buttons.find(
      (button) => normalize(button.label) === normalize(value) && typeof value === 'string',
    )
  const action = (value: unknown): NotificationEvent => {
    const button = match(value)
    return button ? { type: 'action', actionId: button.id } : { type: 'unknown' }
  }
  const lifecycle = (value: unknown): NotificationEvent => {
    switch (normalize(value)?.toLowerCase()) {
      case 'activate':
      case 'clicked':
      case 'contentsclicked':
        return { type: 'click' }
      case 'dismissed':
      case 'hidden':
      case 'closed':
        return { type: 'dismissed' }
      case 'timeout':
      case 'timedout':
        return { type: 'timeout' }
      default:
        return { type: 'unknown' }
    }
  }
  if (platform === 'darwin') {
    if (metadata?.activationType === 'actionClicked') {
      if (!metadata.activationValue && buttons.length === 1)
        return { type: 'action', actionId: buttons[0].id }
      return action(metadata.activationValue)
    }
    return lifecycle(metadata?.activationType ?? response)
  }
  if (platform !== 'win32') return { type: 'unknown' }
  // Windows 原生 action/button 由直接管道或 node-notifier 返回，activationType 可能是按钮名称。
  if (metadata?.action === 'buttonClicked') {
    const button = match(metadata.button)
    if (
      !button ||
      (metadata.activationType && match(metadata.activationType)?.id !== button.id) ||
      (response != null && match(response)?.id !== button.id)
    )
      return { type: 'unknown' }
    return { type: 'action', actionId: button.id }
  }
  if (metadata?.action) return lifecycle(metadata.action)
  if (metadata?.activationType === 'actionClicked')
    return action(metadata.activationValue ?? response)
  const value = metadata?.activationType ?? response
  const event = lifecycle(value)
  if (event.type !== 'unknown') return event
  if (metadata?.activationType && response != null && match(response)?.id !== match(value)?.id)
    return { type: 'unknown' }
  return action(value)
}

/** 限长记录原生回调数据，不记录通知正文。 */
export function callbackValue(value: unknown) {
  if (typeof value === 'string') return JSON.stringify(value.slice(0, 100))
  if (value == null) return null
  return typeof value
}
