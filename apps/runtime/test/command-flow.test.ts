import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import { type WebSocket, WebSocketServer } from 'ws'

import type { RpcResponse } from '@rcm/protocol'

import type { WriteApprovalInfo } from '../src/requests/write-approvals'

/** 启动真正的 Runtime，用临时 Server 与本机审批 API 验证完整执行路径。 */
test('合法命令按策略执行；拒绝、过期和权限撤销均不执行', async () => {
  // 测试直接写入授权配置，先解析临时目录别名以生成规范化的工作区路径。
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rcm-command-flow-')))
  const root = path.join(base, 'project')
  const data = path.join(base, 'runtime-data')
  await fs.mkdir(root)
  await fs.mkdir(data)
  await fs.writeFile(path.join(root, 'registered.cjs'), 'process.stdout.write("registered")')
  await fs.writeFile(path.join(root, 'verification.cjs'), 'process.exit(2)')
  await fs.writeFile(
    path.join(root, 'marker.cjs'),
    "require('node:fs').writeFileSync(process.argv[2], 'ran')",
  )
  const gateway = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(gateway, 'listening')
  const workspaceId = randomUUID()
  const serverId = randomUUID()
  await fs.writeFile(
    path.join(data, 'config.json'),
    JSON.stringify({
      version: 2,
      name: '集成测试',
      activeServerId: serverId,
      workspaces: [
        {
          id: workspaceId,
          name: '临时项目',
          root,
          commands: [
            {
              id: 'registered-echo',
              name: '已登记测试',
              executable: process.execPath,
              args: ['registered.cjs'],
            },
          ],
        },
      ],
      servers: [
        {
          id: serverId,
          name: '测试 Server',
          gateway: `http://127.0.0.1:${(gateway.address() as { port: number }).port}`,
          deviceId: randomUUID(),
          deviceToken: 'test-device-token',
          paused: false,
          workspaces: [
            {
              workspaceId,
              id: workspaceId,
              authorized: true,
              enabled: true,
              policies: {
                fileRead: 'allow',
                fileWrite: 'allow',
                gitRead: 'allow',
                gitWrite: 'allow',
                command: 'allow',
              },
            },
          ],
        },
      ],
    }),
  )
  const responses = new Map<string, RpcResponse>()
  let socket: WebSocket | undefined
  let ready = false
  gateway.on('connection', (ws) => {
    socket = ws
    ws.on('message', (raw) => {
      const message = JSON.parse(raw.toString())
      if (message.kind === 'hello') ready = true
      if (message.kind === 'response') responses.set(message.id, message)
    })
  })
  // 由 Runtime 直接绑定系统分配的端口，避免预先探测再绑定产生竞争。
  const child = spawn(
    process.execPath,
    ['--require', require.resolve('tsx/cjs'), path.resolve(__dirname, '../src/main.ts')],
    {
      env: { ...process.env, RUNTIME_PORT: '0', RUNTIME_DATA_DIR: data },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  )
  let port = 0
  let token = ''
  let stdout = ''
  let stderr = ''
  let spawnError: Error | undefined
  const childClosed = new Promise<void>((resolve) => child.once('close', () => resolve()))
  child.once('error', (error) => {
    spawnError = error
  })
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk
    const localUi = stdout.match(/Local UI: http:\/\/127\.0\.0\.1:(\d+)\/#token=([A-Za-z0-9_-]+)/)
    if (localUi) {
      port = Number(localUi[1])
      token = localUi[2]
    }
  })
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk
  })
  /** 等待本机管理地址、网关握手或 RPC 回包，失败时保留子进程的原始诊断。 */
  async function waitFor<T>(read: () => T | Promise<T>, stage = 'RPC 回包或本机审批') {
    const deadline = Date.now() + 8000
    while (Date.now() < deadline) {
      if (spawnError) throw spawnError
      if (child.exitCode !== null || child.signalCode !== null) {
        // 等待标准错误流关闭，避免遗漏进程退出前的最后一条诊断。
        await childClosed
        throw Error(
          `等待${stage}时 Runtime 已退出（${child.exitCode ?? child.signalCode}）\n${stderr}`,
        )
      }
      const value = await read()
      if (value) return value as NonNullable<T>
      await delay(20)
    }
    throw Error(`等待${stage}超时\n${stderr}`)
  }
  /** 请求实际本机管理接口，失败时保留请求路径、HTTP 状态和响应正文。 */
  async function api(endpoint: string, body?: object, method = body ? 'POST' : 'GET') {
    const apiPath = `/local/api/${endpoint}`
    const response = await fetch(`http://127.0.0.1:${port}${apiPath}`, {
      method,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (!response.ok)
      throw Error(`${method} ${apiPath} 返回 HTTP ${response.status}\n${await response.text()}`)
    return response.json()
  }
  function send(payload: unknown, deadlineAt = Date.now() + 30000) {
    const id = randomUUID()
    socket!.send(
      JSON.stringify({
        kind: 'request',
        version: 2,
        id,
        workspaceId,
        operation: 'command.run',
        payload,
        deadlineAt,
        notifyApproval: true,
      }),
    )
    return id
  }
  const approval = () =>
    waitFor(async () => ((await api('write-approvals')) as WriteApprovalInfo[])[0])
  const payload = (marker: string) => ({
    executable: 'node',
    args: ['marker.cjs', marker],
  })
  try {
    await waitFor(() => ready && port > 0 && token, 'Runtime 管理地址和网关握手')
    expect(stdout).toContain(`\n  Local UI: http://127.0.0.1:${port}/#token=${token}\n`)
    expect(stdout).toContain('\n  This URL is private; do not share its token.\n')
    const registeredId = send({ command: 'registered-echo' })
    expect(await waitFor(() => responses.get(registeredId))).toMatchObject({
      success: true,
      data: { output: 'registered' },
    })
    const automaticId = send({ executable: 'node', args: ['--version'] })
    expect(await waitFor(() => responses.get(automaticId))).toMatchObject({
      success: true,
      commandExecution: { mode: 'automatic' },
    })
    expect(await api('write-approvals')).toEqual([])
    // 同一条内联命令在完全允许时自动执行，切换到审批模式后才进入队列。
    const inline = { executable: 'node', args: ['-e', 'console.log(42)'] }
    const automaticInlineId = send(inline)
    expect(await waitFor(() => responses.get(automaticInlineId))).toMatchObject({
      success: true,
      data: { output: expect.stringContaining('42') },
      commandExecution: { mode: 'automatic' },
    })
    expect(await api('write-approvals')).toEqual([])
    await api('workspaces/' + workspaceId, { serverId, policies: { command: 'approval' } }, 'PATCH')
    const dynamicId = send(inline)
    const dynamicApproval = await approval()
    expect(dynamicApproval.command?.reason).toContain('INTERPRETER_INLINE_CODE')
    expect(responses.has(dynamicId)).toBe(false)
    await api('write-approvals/' + dynamicApproval.id, { approve: true })
    expect(await waitFor(() => responses.get(dynamicId))).toMatchObject({
      success: true,
      data: { output: expect.stringContaining('42') },
      commandExecution: { mode: 'approved' },
    })
    const deniedDynamicId = send(payload('dynamic-denied.txt'))
    const deniedDynamicApproval = await approval()
    await api('write-approvals/' + deniedDynamicApproval.id, { approve: false })
    expect(await waitFor(() => responses.get(deniedDynamicId))).toMatchObject({
      success: false,
      error: { code: 'APPROVAL_DENIED' },
    })
    await expect(fs.stat(path.join(root, 'dynamic-denied.txt'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    await api('workspaces/' + workspaceId, { serverId, policies: { command: 'allow' } }, 'PATCH')
    const commandsPath = 'workspaces/' + workspaceId + '/commands'
    const command = {
      id: 'project-verify',
      name: '项目自定义验证',
      executable: 'node',
      args: ['verification.cjs'],
    }
    expect(await api(commandsPath, command)).toMatchObject(command)
    const temporaryVerify = send({ executable: command.executable, args: command.args })
    const silentFailure = await waitFor(() => responses.get(temporaryVerify))
    expect(silentFailure).toMatchObject({
      success: false,
      data: { exitCode: 2 },
      commandExecution: { mode: 'custom' },
    })
    expect(silentFailure.commandExecution).not.toHaveProperty('commandText')
    const storedConfig = JSON.parse(await fs.readFile(path.join(data, 'config.json'), 'utf8'))
    expect(storedConfig.workspaces[0].commands).toContainEqual(command)
    const registeredVerify = send({ command: command.id })
    const reportedFailure = await waitFor(() => responses.get(registeredVerify))
    expect(reportedFailure).toMatchObject({
      success: false,
      commandExecution: { mode: 'custom' },
    })
    expect(reportedFailure.commandExecution).not.toHaveProperty('commandText')

    await api('workspaces/' + workspaceId, { serverId, policies: { command: 'approval' } }, 'PATCH')
    const customId = send({ command: 'registered-echo' })
    expect(await waitFor(() => responses.get(customId))).toMatchObject({
      success: true,
      commandExecution: { mode: 'custom' },
    })
    expect(await api('write-approvals')).toEqual([])
    const ordinaryId = send({ executable: 'node', args: ['--version'] })
    await api('write-approvals/' + (await approval()).id, { approve: true })
    expect(await waitFor(() => responses.get(ordinaryId))).toMatchObject({
      success: true,
      commandExecution: { mode: 'approved' },
    })
    const blockedId = send({ executable: 'rm', args: ['-rf', '/'] })
    expect(await waitFor(() => responses.get(blockedId))).toMatchObject({
      success: false,
      error: { code: 'COMMAND_SAFETY_DENIED' },
    })
    expect(await api('write-approvals')).toEqual([])
    const approvedId = send(payload('approved.txt'))
    const item = await approval()
    expect(item.command?.text).toContain('approved.txt')
    expect(item.command?.registered).toBe(false)
    await expect(fs.stat(path.join(root, 'approved.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
    await api('write-approvals/' + item.id, { approve: true })
    expect(await waitFor(() => responses.get(approvedId))).toMatchObject({
      success: true,
      data: { exitCode: 0 },
    })
    expect(await fs.readFile(path.join(root, 'approved.txt'), 'utf8')).toBe('ran')
    const deniedId = send(payload('denied.txt'))
    await api('write-approvals/' + (await approval()).id, { approve: false })
    expect(await waitFor(() => responses.get(deniedId))).toMatchObject({
      success: false,
      error: { message: 'APPROVAL_DENIED' },
    })
    // 留出入队和 HTTP 轮询时间，按请求的实际截止时间提交过期审批。
    const deadlineAt = Date.now() + 2000
    const expiredId = send(payload('expired.txt'), deadlineAt)
    const expiring = await approval()
    await delay(Math.max(0, deadlineAt - Date.now() + 1))
    await api('write-approvals/' + expiring.id, { approve: true })
    expect(await waitFor(() => responses.get(expiredId))).toMatchObject({
      success: false,
      error: { message: 'REQUEST_EXPIRED' },
    })
    const revokedId = send(payload('revoked.txt'))
    await approval()
    await api('workspaces/' + workspaceId, { serverId, policies: { command: 'deny' } }, 'PATCH')
    expect(await waitFor(() => responses.get(revokedId))).toMatchObject({ success: false })
    const forbiddenId = send(payload('forbidden.txt'))
    expect(await waitFor(() => responses.get(forbiddenId))).toMatchObject({
      success: false,
      error: { message: 'POLICY_DENIED' },
    })
    expect(await api('write-approvals')).toEqual([])
    for (const marker of ['denied.txt', 'expired.txt', 'revoked.txt', 'forbidden.txt'])
      await expect(fs.stat(path.join(root, marker))).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null)
      child.kill()
    await childClosed
    for (const client of gateway.clients) client.terminate()
    await new Promise<void>((resolve) => gateway.close(() => resolve()))
    await fs.rm(base, { recursive: true, force: true })
  }
}, 20000)
