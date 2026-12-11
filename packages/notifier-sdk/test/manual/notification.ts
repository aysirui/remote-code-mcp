import { randomUUID } from 'node:crypto'
import { stdin, stdout } from 'node:process'
import { createInterface } from 'node:readline/promises'

import { createNotifier, type NotificationButton, type NotificationEvent } from '../../src/core'

/** 仅在已登录的真实桌面中运行，逐项验证用户实际收到的通知与指定按钮回调。 */
async function main() {
  const terminal = createInterface({ input: stdin, output: stdout })
  const client = createNotifier({
    logger: (level, event, details) => console.log(level, event, details),
  })
  const buttons: NotificationButton[] = [
    { id: 'approve', label: 'Approve' },
    { id: 'deny', label: 'Deny' },
    { id: 'review', label: 'Review' },
  ]
  try {
    await client.refresh()
    console.log(client.getStatus())
    if (!client.available()) throw Error('通知组件不可用')
    const plain = randomUUID()
    client.notify({
      id: plain,
      title: 'Notifier SDK',
      body: '普通通知送达测试',
      expiresAt: Date.now() + 60000,
    })
    const received = await terminal.question('是否收到普通通知？[y/N] ')
    client.remove(plain)
    if (received.trim().toLowerCase() !== 'y') throw Error('普通通知未确认送达')
    console.log('PASS 普通通知送达')

    for (const button of buttons) {
      const id = randomUUID()
      console.log('请点击通知中的 ' + button.label)
      const event = await new Promise<NotificationEvent>((resolve) => {
        const timer = setTimeout(() => resolve({ type: 'timeout' }), 60000)
        client.notify(
          {
            id,
            title: 'Notifier SDK · ' + button.label,
            body: '请点击 ' + button.label + '（不执行任何业务操作）',
            buttons,
            expiresAt: Date.now() + 60000,
          },
          (event) => {
            clearTimeout(timer)
            resolve(event)
          },
        )
      })
      client.remove(id)
      if (event.type !== 'action' || event.actionId !== button.id)
        throw Error('预期 ' + button.id + '，实际 ' + JSON.stringify(event))
      console.log('PASS ' + button.label + ' 按钮回调')
    }
    const id = randomUUID()
    client.notify({
      id,
      title: 'Notifier SDK',
      body: '撤回测试：本通知将在确认后撤回',
      expiresAt: Date.now() + 60000,
    })
    if ((await terminal.question('是否收到撤回测试通知？[y/N] ')).trim().toLowerCase() !== 'y')
      throw Error('撤回测试通知未送达')
    client.remove(id)
    if (
      (await terminal.question('该通知是否已从通知中心移除？[y/N] ')).trim().toLowerCase() !== 'y'
    )
      throw Error('撤回未确认')
    console.log('PASS 通知撤回')
    console.log('所有真实桌面交互检查通过。')
  } finally {
    client.dispose()
    terminal.close()
  }
}

void main().catch((error) => {
  console.error('FAIL', error)
  process.exitCode = 1
})
