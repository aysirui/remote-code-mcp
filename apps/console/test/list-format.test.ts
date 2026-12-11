import assert from 'node:assert/strict'
import { test } from 'node:test'

import { operationLabel } from '@rcm/protocol/operations'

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

/** 从包的 ESM 入口读取统一操作名称，不再依赖页面内的 Git 文案映射。 */
test('Git、文件、命令和历史记录使用统一的操作名称', () => {
  const cases = {
    'git.status': '查看 Git 状态',
    git_status: '查看 Git 状态',
    git_add: '暂存变更',
    git_commit: '创建提交',
    git_ls_files: '查询 Git 文件清单',
    'git.branch_list': '查看分支列表',
    git_branch_list: '查看分支列表',
    git_cherry_pick: 'git_cherry_pick',
    file_read: '读取文件',
    command_run: '执行命令',
    file_preview: '预览文件',
    task_report_result: '报告任务结果',
    command_report_verification: '历史验收报告',
    git_unknown: 'git_unknown',
  }
  for (const [operation, label] of Object.entries(cases))
    assert.equal(operationLabel(operation), label)
})
