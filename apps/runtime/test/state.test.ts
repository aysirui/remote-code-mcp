import fs from 'node:fs/promises'

import {
  activeServer,
  addServer,
  authorizeWorkspace,
  type Config,
  defaultWorkspacePolicies,
  load,
  normalizeGateway,
  selectServer,
  serverWorkspaces,
  workspaceViews,
} from '../src/workspace/state'

let config: Config
beforeEach(() => {
  config = {
    version: 2,
    activeServerId: 'remote-server',
    name: '开发电脑',
    workspaces: [
      {
        id: 'directory',
        name: '项目',
        root: '/projects/demo',
        commands: [{ id: 'check', name: '检查', executable: 'node', args: ['--version'] }],
      },
    ],
    servers: [
      {
        id: 'remote-server',
        name: '远程',
        gateway: 'https://rcm.example.com',
        deviceId: 'remote-device',
        deviceToken: 'remote-token',
        paused: false,
        workspaces: [
          {
            workspaceId: 'directory',
            id: 'existing-workspace',
            authorized: true,
            enabled: true,
            policies: {
              fileRead: 'allow',
              fileWrite: 'allow',
              gitRead: 'approval',
              gitWrite: 'approval',
              command: 'deny',
            },
          },
        ],
      },
    ],
  }
})

test.each([
  ['https://rcm.example.com', 'https://rcm.example.com'],
  ['', 'http://localhost:3000'],
])('首次配置使用 SERVER_URL，未指定时使用默认地址', async (serverUrl, expected) => {
  const env = jest.replaceProperty(process, 'env', {
    ...process.env,
    SERVER_URL: serverUrl,
  })
  const read = jest
    .spyOn(fs, 'readFile')
    .mockRejectedValue(Object.assign(Error('未创建配置'), { code: 'ENOENT' }))
  try {
    expect(activeServer(await load()).gateway).toBe(expected)
  } finally {
    read.mockRestore()
    env.restore()
  }
})

test('从配置加载保留设备凭据、工作区 ID 和原授权', () => {
  const server = activeServer(config)
  expect(server.deviceId).toBe('remote-device')
  expect(server.deviceToken).toBe('remote-token')
  expect(serverWorkspaces(config)).toEqual([
    expect.objectContaining({
      id: 'existing-workspace',
      root: '/projects/demo',
      policies: {
        fileRead: 'allow',
        fileWrite: 'allow',
        gitRead: 'approval',
        gitWrite: 'approval',
        command: 'deny',
      },
    }),
  ])
  const reloaded = JSON.parse(JSON.stringify(config)) as Config
  expect(reloaded).toEqual(config)
  expect(reloaded.workspaces[0].commands?.[0].id).toBe('check')
})

test('切换本地与远程服务器并重载配置后恢复各自的设备身份和权限', () => {
  const remote = activeServer(config)
  const local = addServer(config, 'http://localhost:3000', '本地开发')
  local.deviceId = 'local-device'
  local.deviceToken = 'local-token'
  authorizeWorkspace(local, config.workspaces[0].id)
  selectServer(config, local.id)
  expect(activeServer(config).deviceToken).toBe('local-token')
  const reloaded = JSON.parse(JSON.stringify(config)) as Config
  selectServer(reloaded, remote.id)
  expect(activeServer(reloaded).deviceToken).toBe('remote-token')
  expect(serverWorkspaces(reloaded)[0].policies).toEqual({
    fileRead: 'allow',
    fileWrite: 'allow',
    gitRead: 'approval',
    gitWrite: 'approval',
    command: 'deny',
  })
  selectServer(reloaded, local.id)
  expect(serverWorkspaces(reloaded)[0].policies.fileWrite).toBe('deny')
})

test('新增服务器默认没有工作区访问权限，不继承其他服务器的写入授权', () => {
  const local = addServer(config, 'http://localhost:3000')
  selectServer(config, local.id)
  expect(serverWorkspaces(config)).toEqual([])
  expect(workspaceViews(config)[0]).toMatchObject({
    authorized: false,
    enabled: false,
  })
})

test('同一目录在不同服务器使用独立权限和远程 ID，重复授权保持原 ID', () => {
  const remote = activeServer(config)
  const local = addServer(config, 'http://localhost:3000')
  const grant = authorizeWorkspace(local, config.workspaces[0].id)
  expect(grant.id).not.toBe(remote.workspaces[0].id)
  expect(authorizeWorkspace(local, config.workspaces[0].id)).toBe(grant)
  grant.policies.fileWrite = 'allow'
  grant.policies.fileRead = 'approval'
  remote.workspaces[0].policies.fileWrite = 'deny'
  expect(grant.policies.fileWrite).toBe('allow')
  expect(serverWorkspaces(config, remote)[0].policies.fileWrite).toBe('deny')
})

test('取消授权立即停止暴露工作区，重新授权保留 ID 但恢复只读审批', () => {
  const server = activeServer(config)
  const grant = server.workspaces[0]
  grant.authorized = false
  expect(serverWorkspaces(config)).toEqual([])
  const restored = authorizeWorkspace(server, config.workspaces[0].id)
  expect(restored.id).toBe('existing-workspace')
  expect(restored.policies).toEqual({
    fileRead: 'allow',
    fileWrite: 'deny',
    gitRead: 'allow',
    gitWrite: 'deny',
    command: 'deny',
  })
})

test('已登记工作区的旧权限缺失时保留身份与自定义命令，重新配置后按新权限同步', async () => {
  const grant = activeServer(config).workspaces[0]
  Reflect.deleteProperty(grant, 'policies')
  const read = jest.spyOn(fs, 'readFile').mockResolvedValue(JSON.stringify(config))
  try {
    const loaded = await load()
    expect(serverWorkspaces(loaded)[0]).toMatchObject({
      id: 'existing-workspace',
      commands: [{ id: 'check' }],
      policies: {
        fileRead: 'deny',
        fileWrite: 'deny',
        gitRead: 'deny',
        gitWrite: 'deny',
        command: 'deny',
      },
    })
    activeServer(loaded).workspaces[0].policies = { ...defaultWorkspacePolicies }
    expect(serverWorkspaces(loaded)[0]).toMatchObject({
      id: 'existing-workspace',
      policies: defaultWorkspacePolicies,
    })
  } finally {
    read.mockRestore()
  }
})

test('重复添加规范化后相同的地址复用原配置，不覆盖名称和配对凭据', () => {
  const server = activeServer(config)
  expect(addServer(config, 'https://RCM.example.com:443/', '另一个名称')).toBe(server)
  expect(config.servers).toHaveLength(1)
  expect(server.deviceToken).toBe('remote-token')
  expect(normalizeGateway('http://localhost:3000/')).toBe('http://localhost:3000')
})

test.each([
  'http://remote.example.com',
  'https://example.com/mcp',
  'https://user:pass@example.com',
  'https://example.com?token=x',
])('拒绝错误服务器地址 %s', (gateway) => {
  expect(() => addServer(config, gateway)).toThrow()
  expect(config.servers).toHaveLength(1)
})
