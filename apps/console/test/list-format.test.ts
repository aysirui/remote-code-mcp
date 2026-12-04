import assert from 'node:assert/strict'
import { test } from 'node:test'

import { eventLabel } from '../src/utils/list-format.ts'

/** 当前 Server 产生的安全审计事件均应显示中文名称。 */
test('安全审计事件显示对应中文名称', () => {
  const events = {
    'settings.update': '更新运行配置',
    'workspace.revoke': '撤销工作区授权',
    'device.revoke': '撤销设备授权',
    'oauth.grant.created': '创建 AI 授权',
    'oauth.grant.revoke': '撤销 AI 授权',
    'user.status.change': '变更用户状态',
  }
  for (const [event, label] of Object.entries(events)) assert.equal(eventLabel(event), label)
})

test('未知安全事件保留原始事件标识', () => {
  assert.equal(eventLabel('unknown.event'), 'unknown.event')
})
