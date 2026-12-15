import { type Ref, ref } from 'vue'

import { ElMessage, ElMessageBox } from 'element-plus'

import type { SandboxPolicy, SharedPathCandidate, ToolPathCandidate } from '@rcm/sandbox'

import type { CommandView, DirectoryBrowser, RuntimeStatus, WorkspaceView } from '../types/runtime'

/** 工作区、权限策略和固定命令登记仅通过 Runtime 本地 API 管理。 */
export function useWorkspaces(
  status: Ref<RuntimeStatus>,
  api: <T = unknown>(
    path: string,
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    data?: unknown,
  ) => Promise<T>,
  refresh: () => Promise<void>,
  reportError: (error: unknown) => void,
) {
  const policyBusy = ref(new Set<string>())
  const folder = ref('')
  const folderName = ref('')
  const showAdd = ref(false)
  const browse = ref<DirectoryBrowser | null>(null)
  const commandWorkspace = ref<WorkspaceView | null>(null)
  const sandboxWorkspace = ref<WorkspaceView | null>(null)
  const sandboxDraft = ref<SandboxPolicy | null>(null)
  const sandboxLoading = ref(false)
  const sandboxSaving = ref(false)
  const sandboxError = ref('')
  const sandboxResources = ref<{
    sharedPaths: SharedPathCandidate[]
    toolPaths: ToolPathCandidate[]
    defaultSharedPaths: string[]
  } | null>(null)
  const sandboxDiscovering = ref(false)
  const commandId = ref('')
  const commandName = ref('')
  const commandExecutable = ref('')
  const commandArgs = ref('[]')

  /** 独立切换当前服务器对本地工作区的授权，不影响其他服务器的授权记录。 */
  async function toggleWorkspaceAuthorization(workspace: WorkspaceView) {
    try {
      await ElMessageBox.confirm(
        workspace.authorized
          ? `停止向当前服务器开放 ${workspace.name}？其他服务器的权限保持不变。`
          : `允许当前服务器读取文件与 Git 信息，授权工作区 ${workspace.name}？`,
        workspace.authorized ? '取消工作区授权' : '授权工作区',
        { type: 'warning' },
      )
      await api('workspaces/' + workspace.id, 'PATCH', {
        serverId: workspace.serverId,
        authorized: !workspace.authorized,
      })
      await refresh()
    } catch (error: unknown) {
      reportError(error)
    }
  }

  /** 停用暂停全部远程操作，重新启用沿用已保存的五类策略。 */
  async function toggleWorkspaceEnabled(w: WorkspaceView) {
    try {
      if (w.enabled)
        await ElMessageBox.confirm(
          '停用将停止远程操作，并取消此工作区的待审批请求。',
          '停用工作区',
          { type: 'warning' },
        )
      await api('workspaces/' + w.id, 'PATCH', { serverId: w.serverId, enabled: !w.enabled })
      await refresh()
    } catch (error: unknown) {
      reportError(error)
    }
  }

  /** 在 Runtime 本机浏览目录；绝对路径只返回本地页面，不同步到 Server。 */
  async function openBrowse(p?: string) {
    try {
      browse.value = await api<DirectoryBrowser>(
        'browse' + (p ? '?path=' + encodeURIComponent(p) : ''),
      )
    } catch (error: unknown) {
      reportError(error)
    }
  }

  /** 将当前浏览位置设为待授权工作区根目录。 */
  function pickDir() {
    if (!browse.value) return
    folder.value = browse.value.path
    browse.value = null
  }

  /** 将用户选择的本地目录登记为工作区，初始权限只允许文件和 Git 读取。 */
  async function addWorkspace() {
    try {
      await api('workspaces', 'POST', {
        serverId: status.value.serverId,
        root: folder.value,
        name: folderName.value,
      })
      showAdd.value = false
      folder.value = ''
      folderName.value = ''
      await refresh()
      ElMessage.success('工作区授权成功')
    } catch (error: unknown) {
      reportError(error)
    }
  }

  /** 批量或单项保存当前服务器的权限；扩大为自动执行时统一确认一次。 */
  async function updatePolicies(w: WorkspaceView, policies: Partial<WorkspaceView['policies']>) {
    if (!w.authorized || policyBusy.value.has(w.id)) return
    const entries = Object.entries(policies) as [
      keyof WorkspaceView['policies'],
      WorkspaceView['policies']['command'],
    ][]
    const changes = entries.filter(([key, policy]) => w.policies[key] !== policy)
    if (!changes.length) return
    policyBusy.value.add(w.id)
    try {
      if (changes.some(([, policy]) => policy === 'allow')) {
        const description = changes.some(([key, policy]) => key === 'command' && policy === 'allow')
          ? w.sandboxPolicy
            ? '所选权限下的合法操作将自动执行，命令仍受已配置的沙箱限制。安全禁止规则仍然生效。'
            : '所选权限下的合法操作将自动执行。命令以本机账号权限运行，可访问项目外文件和网络；请仅对可信客户端启用。安全禁止规则仍然生效。'
          : '所选权限下的合法操作将不再逐次确认，安全禁止规则仍然生效。'
        await ElMessageBox.confirm(description, `确认允许 ${w.name} 的操作`, {
          type: 'warning',
          confirmButtonText: '确认允许',
        })
      }
      if (status.value.serverId !== w.serverId) return
      await api('workspaces/' + w.id, 'PATCH', {
        serverId: w.serverId,
        policies: Object.fromEntries(changes),
      })
      await refresh()
      ElMessage.success('权限策略已更新')
    } catch (error: unknown) {
      reportError(error)
    } finally {
      policyBusy.value.delete(w.id)
    }
  }

  /** 修改单项权限，沿用统一的确认及保存逻辑。 */
  function changePolicy(
    w: WorkspaceView,
    domain: keyof WorkspaceView['policies'],
    policy: WorkspaceView['policies']['command'],
  ) {
    return updatePolicies(w, { [domain]: policy })
  }

  /** 一次设置五类权限，不改变工作区启用状态或服务器授权。 */
  function changeAllPolicies(w: WorkspaceView, policy: WorkspaceView['policies']['command']) {
    return updatePolicies(w, {
      fileRead: policy,
      fileWrite: policy,
      gitRead: policy,
      gitWrite: policy,
      command: policy,
    })
  }

  /** 打开本机沙箱配置。获取默认配置不会触发原生环境检测。 */
  async function configureSandbox(w: WorkspaceView) {
    sandboxWorkspace.value = w
    sandboxDraft.value = w.sandboxPolicy ?? null
    sandboxLoading.value = false
    sandboxSaving.value = false
    sandboxResources.value = null
    sandboxDiscovering.value = false
    sandboxError.value = ''
    if (!sandboxDraft.value) await loadSandboxDefaults()
  }

  async function loadSandboxDefaults() {
    const w = sandboxWorkspace.value
    if (!w || sandboxLoading.value || sandboxSaving.value || sandboxDiscovering.value) return
    sandboxLoading.value = true
    sandboxResources.value = null
    sandboxError.value = ''
    try {
      const policy = await api<SandboxPolicy>(
        'workspaces/' + w.id + '/sandbox-policy?serverId=' + encodeURIComponent(w.serverId),
      )
      if (sandboxWorkspace.value === w && status.value.serverId === w.serverId)
        sandboxDraft.value = policy
    } catch (error: unknown) {
      if (sandboxWorkspace.value === w)
        sandboxError.value = error instanceof Error ? error.message : '无法加载默认配置'
    } finally {
      if (sandboxWorkspace.value === w) sandboxLoading.value = false
    }
  }

  /** 关闭、保存或校验失败都不会修改尚未保存的工作区权限。 */
  async function discoverSandboxResources() {
    const w = sandboxWorkspace.value
    if (!w || sandboxLoading.value || sandboxSaving.value || sandboxDiscovering.value) return
    sandboxDiscovering.value = true
    sandboxError.value = ''
    try {
      const resources = await api<{
        sharedPaths: SharedPathCandidate[]
        toolPaths: ToolPathCandidate[]
        defaultSharedPaths: string[]
      }>('workspaces/' + w.id + '/sandbox-resources?serverId=' + encodeURIComponent(w.serverId))
      if (sandboxWorkspace.value === w && status.value.serverId === w.serverId)
        sandboxResources.value = resources
    } catch (error: unknown) {
      if (sandboxWorkspace.value === w)
        sandboxError.value = error instanceof Error ? error.message : '资源发现失败'
    } finally {
      if (sandboxWorkspace.value === w) sandboxDiscovering.value = false
    }
  }

  function closeSandbox() {
    if (!sandboxSaving.value) sandboxWorkspace.value = null
  }

  async function saveSandbox(policy: SandboxPolicy | null) {
    const w = sandboxWorkspace.value
    if (!w || sandboxSaving.value || sandboxLoading.value || sandboxDiscovering.value) return
    if (policy === null && !w.sandboxPolicy) {
      closeSandbox()
      return
    }
    sandboxSaving.value = true
    sandboxError.value = ''
    try {
      if (policy === null)
        await ElMessageBox.confirm(
          '关闭后命令将以本机账号运行，不再受到文件和网络隔离限制。原有审批及安全禁止规则仍然生效。',
          '关闭命令沙箱',
          { type: 'warning', confirmButtonText: '确认关闭' },
        )
      if (sandboxWorkspace.value !== w || status.value.serverId !== w.serverId) return
      await api('workspaces/' + w.id, 'PATCH', { serverId: w.serverId, sandboxPolicy: policy })
      if (sandboxWorkspace.value !== w) return
      sandboxWorkspace.value = null
      await refresh()
      ElMessage.success(policy ? '命令沙箱配置已保存' : '命令沙箱已关闭')
    } catch (error: unknown) {
      if (error === 'cancel' || error === 'close') return
      if (sandboxWorkspace.value === w)
        sandboxError.value = error instanceof Error ? error.message : '无法保存沙箱配置'
    } finally {
      if (sandboxWorkspace.value === w || sandboxWorkspace.value === null)
        sandboxSaving.value = false
    }
  }

  /** 打开当前工作区的本地命令登记表单，远程 AI 无法编辑命令定义。 */
  function showCommandForm(w: WorkspaceView) {
    commandWorkspace.value = w
    commandId.value = ''
    commandName.value = ''
    commandExecutable.value = ''
    commandArgs.value = '[]'
  }

  /** 保存本地固定命令定义；临时命令按权限及风险规则执行，不会自动登记。 */
  async function addCommand() {
    const workspace = commandWorkspace.value
    if (!workspace) return
    try {
      const args: unknown = JSON.parse(commandArgs.value)
      if (!Array.isArray(args) || !args.every((item) => typeof item === 'string'))
        throw Error('参数必须是 JSON 字符串数组，例如 ["run", "lint"]')
      await api('workspaces/' + workspace.id + '/commands', 'POST', {
        id: commandId.value,
        name: commandName.value,
        executable: commandExecutable.value,
        args,
      })
      commandWorkspace.value = null
      await refresh()
      ElMessage.success('本地命令已添加')
    } catch (error: unknown) {
      reportError(error)
    }
  }

  /** 删除本地命令登记项；审批中的命令会在执行前重新校验指纹。 */
  async function deleteCommand(w: WorkspaceView, command: CommandView) {
    try {
      await ElMessageBox.confirm(
        '确认移除 ' + command.name + '？这会使尚未完成的审批请求失效。',
        '移除本地命令',
        { type: 'warning', confirmButtonText: '移除命令', confirmButtonType: 'danger' },
      )
      await api('workspaces/' + w.id + '/commands/' + encodeURIComponent(command.id), 'DELETE')
      await refresh()
      ElMessage.success('本地命令已移除')
    } catch (error: unknown) {
      reportError(error)
    }
  }

  /** 移除本地工作区登记及其服务器授权，并取消该工作区的待审批任务。 */
  async function remove(w: WorkspaceView) {
    try {
      await ElMessageBox.confirm(
        '确认从本机目录清单及所有服务器授权中移除 ' + w.name + '？本地文件会保留。',
        '移除工作区',
        { type: 'warning', confirmButtonText: '移除工作区', confirmButtonType: 'danger' },
      )
      await api('workspaces/' + w.id, 'DELETE')
      await refresh()
    } catch (error: unknown) {
      reportError(error)
    }
  }

  return {
    folder,
    folderName,
    showAdd,
    browse,
    commandWorkspace,
    commandId,
    commandName,
    commandExecutable,
    commandArgs,
    toggleWorkspaceAuthorization,
    toggleWorkspaceEnabled,
    openBrowse,
    pickDir,
    addWorkspace,
    changePolicy,
    changeAllPolicies,
    policyBusy,
    configureSandbox,
    sandboxWorkspace,
    sandboxDraft,
    sandboxLoading,
    sandboxSaving,
    sandboxError,
    sandboxResources,
    sandboxDiscovering,
    discoverSandboxResources,
    loadSandboxDefaults,
    closeSandbox,
    saveSandbox,
    showCommandForm,
    addCommand,
    deleteCommand,
    remove,
  }
}
