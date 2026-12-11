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
      delayed: { type: 'boolean' },
      deadline: { type: 'string' },
      help: { type: 'boolean' },
    },
  })
  if (values.help) {
    console.log(
      'test:manual [--brand] [--identity-only] [--inspect] [--app-name NAME] [--app-id ID] [--icon PATH] [--directory PATH] [--delayed --deadline 120]',
    )
    return
  }
  if (
    values.inspect &&
    (values.brand ||
      values['identity-only'] ||
      values.delayed ||
      values.icon ||
      values.directory ||
      values.deadline)
  )
    throw Error('--inspect 仅可与 --app-name、--app-id 组合')
  if (
    !values.inspect &&
    !values.brand &&
    (values['app-name'] || values['app-id'] || values.icon || values.directory)
  )
    throw Error('品牌参数需与 --brand 组合')
  if (values.deadline !== undefined && !values.delayed)
    throw Error('--deadline 需与 --delayed 组合')
  if (
    values.delayed &&
    (!values.brand ||
      values['identity-only'] ||
      process.platform !== 'win32' ||
      process.arch !== 'x64')
  )
    throw Error('--delayed 需在 Windows x64 使用已注册的 --brand 完整测试')
  const deadlineSeconds = Number(values.deadline ?? '120')
  if (
    values.delayed &&
    (!Number.isInteger(deadlineSeconds) || deadlineSeconds < 35 || deadlineSeconds > 300)
  )
    throw Error('延迟测试时限需为 35 至 300 秒的整数')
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
    // 显式延迟测试覆盖生产 SDK，而非仅验证底层 SnoreToast。
    if (values.delayed) {
      const id = randomUUID()
      const started = Date.now()
      console.log('请勿点击横幅；至少等待 30 秒后，从通知中心点击「查看详情」。')
      const event = await new Promise<NotificationEvent>((resolve) => {
        const timer = setTimeout(() => resolve({ type: 'timeout' }), deadlineSeconds * 1000)
        const hint = setTimeout(
          () => console.log('已到 30 秒，请打开通知中心点击「查看详情」。'),
          30000,
        )
        client.notify(
          {
            id,
            title: 'Notifier SDK · 延迟交互',
            body: '等待横幅消失，30 秒后从通知中心点击「查看详情」',
            buttons,
            expiresAt: started + deadlineSeconds * 1000,
          },
          (event) => {
            if (event.type === 'unknown') return
            clearTimeout(timer)
            clearTimeout(hint)
            resolve(event)
          },
        )
      })
      client.remove(id)
      const elapsed = Date.now() - started
      if (event.type !== 'action' || event.actionId !== 'review' || elapsed < 30000)
        throw Error('延迟交互失败或点击过早：' + JSON.stringify({ event, elapsedMs: elapsed }))
      console.log('PASS 通知中心延迟交互（' + elapsed + 'ms）')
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
