import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import type { Response, Router } from 'express'

import { deniedWorkspacePolicies, WorkspacePoliciesSchema } from '@rcm/protocol'
import {
  discoverDefaultSharedPaths,
  discoverSharedPaths,
  discoverToolPaths,
  sandbox,
} from '@rcm/sandbox'

import { validateLocalCommand } from '../operations/command/core/registry'
import { validateRuntimeSandboxPolicy } from '../operations/command/execution/sandbox-policy'
import { evaluateCommandRisk } from '../operations/command/risk'
import type { WriteApprovalQueue } from '../requests/write-approvals'
import { assertWorkspaceRoot } from '../workspace/filesystem/path-safety'
import {
  activeServer,
  authorizeWorkspace,
  type Config,
  dataDir,
  normalizePolicies,
  save,
  type ServerProfile,
  type WorkspaceAuthorization,
  workspaceViews,
} from '../workspace/state'

import type { LocalEvents } from './local-events'

/** 本地工作区路由只接收授权状态与配置能力，不管理 HTTP Server 生命周期。 */
export interface WorkspaceRoutesContext {
  api: Router
  config: Config
  approvals: WriteApprovalQueue
  events: LocalEvents
  sync: () => Promise<void>
  requireActiveServer: (id: unknown) => ServerProfile
  publishConfig: () => void
  fail: (res: Response, error: unknown) => Response
}

/** 注册工作区、命令清单和本地目录浏览路由。 */
export function registerWorkspaceRoutes(context: WorkspaceRoutesContext) {
  const { api, config, approvals, events, sync, requireActiveServer, publishConfig, fail } = context
  /** 仅在本地展示目录供用户选择工作区，绝对路径不发送到 Server。 */
  api.get('/browse', async (req, res) => {
    try {
      const dir = await fs.realpath(String(req.query.path || os.homedir()))
      const entry = await fs.stat(dir)
      if (!entry.isDirectory()) throw Error('Folder required')
      const entries = (await fs.readdir(dir, { withFileTypes: true }))
        .filter((x) => x.isDirectory() && !x.name.startsWith('.'))
        .slice(0, 250)
        .map((x) => ({ name: x.name, path: path.join(dir, x.name) }))
      res.json({ path: dir, parent: path.dirname(dir), entries })
    } catch (error: unknown) {
      res.status(400).json({ error: error instanceof Error ? error.message : 'Browse failed' })
    }
  })

  /** 本地目录共用，各服务器的访问权限独立展示。 */
  api.get('/workspaces', (_req, res) => res.json(workspaceViews(config)))
  /** 环境检测仅在本机管理 API 提供，不同步绝对路径和 SDK 信息。 */
  api.get('/sandbox', async (_req, res) => res.json(await sandbox.detect()))
  /** 仅在打开默认沙箱配置时生成策略快照，不进行原生环境探测。 */
  api.get('/workspaces/:id/sandbox-policy', async (req, res) => {
    try {
      const server = requireActiveServer(req.query.serverId)
      const workspace = config.workspaces.find((item) => item.id === req.params.id)
      if (
        !workspace ||
        !server.workspaces.some((grant) => grant.workspaceId === workspace.id && grant.authorized)
      )
        throw Error('请先授权此服务器访问工作区')
      res.json(
        await validateRuntimeSandboxPolicy(
          await sandbox.createPolicy({ cwd: workspace.root, protectedPaths: [dataDir] }),
          dataDir,
          workspace.root,
        ),
      )
    } catch (error) {
      fail(res, error)
    }
  })
  /** 仅本机操作员主动发现资源，不读取内容、不修改授权、不启动沙箱。 */
  api.get('/workspaces/:id/sandbox-resources', async (req, res) => {
    try {
      const server = requireActiveServer(req.query.serverId)
      const workspace = config.workspaces.find((item) => item.id === req.params.id)
      if (
        !workspace ||
        !server.workspaces.some((grant) => grant.workspaceId === workspace.id && grant.authorized)
      )
        throw Error('请先授权此服务器访问工作区')
      // 与默认策略相同的保护边界：禁止将 Runtime 数据目录作为发现范围。
      await validateRuntimeSandboxPolicy(
        await sandbox.createPolicy({
          cwd: workspace.root,
          protectedPaths: [dataDir],
          includeTools: false,
          includeSharedResources: false,
        }),
        dataDir,
        workspace.root,
      )
      const [sharedPaths, toolPaths, defaultSharedPaths] = await Promise.all([
        discoverSharedPaths(workspace.root),
        discoverToolPaths(workspace.root, { protectedPaths: [dataDir] }),
        discoverDefaultSharedPaths(workspace.root, [dataDir]),
      ])
      res.json({ sharedPaths, toolPaths, defaultSharedPaths })
    } catch (error) {
      fail(res, error)
    }
  })
  api.post('/workspaces', async (req, res) => {
    try {
      const server = requireActiveServer(req.body.serverId)
      const root = await fs.realpath(String(req.body.root || ''))
      if (!(await fs.stat(root)).isDirectory()) throw Error('目录不存在')
      await assertWorkspaceRoot({ root })
      if ([os.homedir(), path.parse(root).root].includes(root))
        throw Error('不能授权整个用户目录或磁盘根目录')
      let workspace = config.workspaces.find((item) =>
        process.platform === 'win32'
          ? item.root.toLowerCase() === root.toLowerCase()
          : item.root === root,
      )
      if (!workspace) {
        workspace = {
          id: randomUUID(),
          name: String(req.body.name || path.basename(root)).slice(0, 128),
          root,
          commands: [],
        }
        config.workspaces.push(workspace)
      }
      authorizeWorkspace(server, workspace.id)
      await save(config)
      await sync()
      events.publish('workspaces')
      events.publish('status')
      res.json({ id: workspace.id })
    } catch (error: unknown) {
      fail(res, error)
    }
  })
  api.patch('/workspaces/:id', async (req, res) => {
    try {
      const server = requireActiveServer(req.body.serverId)
      const workspace = config.workspaces.find((item) => item.id === req.params.id)
      if (!workspace) throw Error('工作区不存在')
      const policyUpdates = req.body.policies
      const parsedPolicies = WorkspacePoliciesSchema.partial()
        .strict()
        .parse(policyUpdates ?? {})
      if (req.body.authorized !== undefined && typeof req.body.authorized !== 'boolean')
        throw Error('授权状态无效')
      let grant = server.workspaces.find((item) => item.workspaceId === workspace.id)
      if (req.body.authorized === true) grant = authorizeWorkspace(server, workspace.id)
      if (!grant || (!grant.authorized && req.body.authorized !== false))
        throw Error('请先授权此服务器访问工作区')
      const next: WorkspaceAuthorization = {
        workspaceId: grant.workspaceId,
        id: grant.id,
        authorized: grant.authorized,
        enabled: grant.enabled,
        policies: normalizePolicies(grant.policies),
        sandboxPolicy: grant.sandboxPolicy,
      }
      if (req.body.authorized === false) next.authorized = false
      if (typeof req.body.enabled === 'boolean') next.enabled = req.body.enabled
      next.policies = { ...next.policies, ...parsedPolicies }
      next.policies = WorkspacePoliciesSchema.parse(
        next.authorized ? next.policies : deniedWorkspacePolicies,
      )
      if (req.body.sandboxPolicy !== undefined) {
        if (req.body.sandboxPolicy === null) {
          delete next.sandboxPolicy
        } else {
          const policy = await validateRuntimeSandboxPolicy(
            req.body.sandboxPolicy,
            dataDir,
            workspace.root,
          )
          const detection = await sandbox.detect(policy)
          if (!detection.available)
            throw Error(detection.issues.map((issue) => issue.message).join('；'))
          next.sandboxPolicy = policy
        }
      }
      server.workspaces[server.workspaces.indexOf(grant)] = next
      approvals.rejectWorkspace(grant.id)
      await save(config)
      await sync()
      publishConfig()
      res.json({ ok: true })
    } catch (error: unknown) {
      fail(res, error)
    }
  })
  const rejectWorkspaceApprovals = (id: string) => {
    const grant = activeServer(config).workspaces.find((item) => item.workspaceId === id)
    if (grant) approvals.rejectWorkspace(grant.id)
  }

  /**
   * 本机管理界面登记固定命令。远程调用可以执行临时命令，但不能登记。
   * 登记命令后重新核验待审批请求，云端授权不随登记项变更。
   */
  api.post('/workspaces/:id/commands', async (req, res) => {
    try {
      const workspace = config.workspaces.find((w) => w.id === req.params.id)
      if (!workspace) return res.status(404).json({ error: 'Workspace not found' })
      const command = validateLocalCommand(req.body)
      if (evaluateCommandRisk(command, true).level === 'critical')
        throw Error('COMMAND_SAFETY_DENIED')
      if ((workspace.commands || []).length >= 20) throw Error('TOO_MANY_COMMANDS')
      if ((workspace.commands || []).some((item) => item.id === command.id))
        throw Error('COMMAND_ALREADY_EXISTS')
      workspace.commands = [...(workspace.commands || []), command]
      await save(config)
      rejectWorkspaceApprovals(workspace.id)
      events.publish('workspaces')
      return res.json(command)
    } catch (error: unknown) {
      return res
        .status(400)
        .json({ error: error instanceof Error ? error.message : 'Invalid command' })
    }
  })

  /** 删除本地命令配置并取消所有待审批的工作区请求。 */
  api.delete('/workspaces/:id/commands/:commandId', async (req, res) => {
    try {
      const workspace = config.workspaces.find((w) => w.id === req.params.id)
      if (!workspace) return res.status(404).json({ error: 'Workspace not found' })
      const current = workspace.commands || []
      if (!current.some((item) => item.id === req.params.commandId))
        return res.status(404).json({ error: 'Command not found' })
      workspace.commands = current.filter((item) => item.id !== req.params.commandId)
      await save(config)
      rejectWorkspaceApprovals(workspace.id)
      events.publish('workspaces')
      return res.json({ ok: true })
    } catch (error: unknown) {
      return res
        .status(400)
        .json({ error: error instanceof Error ? error.message : 'Delete failed' })
    }
  })

  /** 移除工作区授权并同步云端，同时立即拒绝该工作区的待审批操作。 */
  api.delete('/workspaces/:id', async (req, res) => {
    rejectWorkspaceApprovals(String(req.params.id))
    for (const server of config.servers)
      server.workspaces = server.workspaces.filter((grant) => grant.workspaceId !== req.params.id)
    config.workspaces = config.workspaces.filter((w) => w.id !== req.params.id)
    await save(config)
    await sync()
    events.publish('workspaces')
    res.json({ ok: true })
  })
}
