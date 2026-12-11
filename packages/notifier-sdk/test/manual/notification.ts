import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { stdin, stdout } from 'node:process'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'

import sharp from 'sharp'

import { inspectIdentity } from '../../src/adapters/windows/identity'
import { createNotifier, type NotificationButton, type NotificationEvent } from '../../src/core'

/** 仅在已登录的真实桌面中运行，逐项验证用户实际收到的通知与指定按钮回调。 */
async function main() {
  const { values } = parseArgs({
    options: {
      brand: { type: 'boolean' },
      'identity-only': { type: 'boolean' },
      inspect: { type: 'boolean' },
      'app-name': { type: 'string' },
      'app-id': { type: 'string' },
      icon: { type: 'string' },
      directory: { type: 'string' },
    },
  })
  const appName = values['app-name'] ?? 'Notifier SDK Test'
  const appId = values['app-id'] ?? 'com.aysirui.notifier-sdk.test'
  if (values.inspect) {
    if (process.platform !== 'win32') throw Error('身份注册检查仅支持 Windows')
    console.log(await inspectIdentity({ appName, appId }))
    return
  }
  const brand = values.brand
    ? {
        appName,
        appId,
        directory: values.directory
          ? path.resolve(values.directory)
          : path.join(homedir(), '.notifier-sdk-test', 'notifications'),
        logo: async () =>
          values.icon
            ? readFile(path.resolve(values.icon))
            : sharp(
                Buffer.from(
                  '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><rect width="128" height="128" rx="24" fill="#2563eb"/><path d="M32 64l20 20 44-44" stroke="white" fill="none" stroke-width="12"/></svg>',
                ),
              )
                .png()
                .toBuffer(),
      }
    : undefined
  const terminal = createInterface({ input: stdin, output: stdout })
  const client = createNotifier({
    ...(brand ? { brand } : {}),
    logger: (level, event, details) => console.log(level, event, details),
  })
  const buttons: NotificationButton[] = [
    { id: 'approve', label: '批准' },
    { id: 'deny', label: '拒绝' },
    { id: 'review', label: '查看详情' },
  ]
  try {
    await client.refresh()
    console.log(client.getStatus())
    if (!client.available()) throw Error('通知组件不可用')
    if (brand && client.getStatus().branding !== 'registered')
      throw Error('自定义应用身份注册未通过，不能以默认身份测试成功替代')
    if (values['identity-only']) {
      console.log('PASS 组件及应用身份初始化（未测试桌面交互）')
      return
    }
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
    // 原生通知超时后回调通道已关闭，不将通知中心延迟点击作为验收项目。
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
