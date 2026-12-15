<script setup lang="ts">
import { inject } from 'vue'

import {
  CircleCheck,
  Delete,
  FolderOpened,
  Lock,
  MoreFilled,
  Plus,
  Setting,
  Unlock,
} from '@element-plus/icons-vue'

import RuntimePage from '../../components/RuntimePage.vue'
import RuntimePanel from '../../components/RuntimePanel.vue'
import type { RuntimeContext } from '../../composables/use-runtime-console'

import SandboxSettingsDialog from './components/SandboxSettingsDialog.vue'

const {
  status,
  workspaces,
  toggleWorkspaceAuthorization,
  toggleWorkspaceEnabled,
  showAdd,
  folder,
  folderName,
  browse,
  openBrowse,
  pickDir,
  addWorkspace,
  changePolicy,
  changeAllPolicies,
  policyBusy,
  commandWorkspace,
  commandId,
  commandName,
  commandExecutable,
  commandArgs,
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
} = inject<RuntimeContext>('runtime')!

const permissions = [
  { key: 'fileRead', name: '文件读取', description: '浏览、搜索、读取与预览' },
  { key: 'fileWrite', name: '文件修改', description: '创建、写入、移动与删除' },
  { key: 'gitRead', name: 'Git 读取', description: '状态、差异与提交历史' },
  { key: 'gitWrite', name: 'Git 修改', description: '暂存与本地提交' },
  { key: 'command', name: '命令执行', description: '运行命令受全部五项权限约束；可独立配置沙箱' },
] as const

type Workspace = (typeof workspaces.value)[number]
function onWorkspaceAction(action: string, workspace: Workspace) {
  switch (action) {
    case 'authorization':
      void toggleWorkspaceAuthorization(workspace)
      break
    case 'enabled':
      void toggleWorkspaceEnabled(workspace)
      break
    case 'sandbox':
      void configureSandbox(workspace)
      break
    case 'command':
      showCommandForm(workspace)
      break
    case 'remove':
      void remove(workspace)
      break
  }
}
</script>

<template>
  <RuntimePage
    title="本地工作区"
    description="管理本机项目、服务器访问授权、操作权限及自定义命令。">
    <template v-if="workspaces.length" #actions>
      <el-button type="primary" :icon="Plus" @click="showAdd = true">添加项目</el-button>
    </template>
    <RuntimePanel
      :title="status.serverName || '尚未选择服务器'"
      :description="status.gateway || '尚未配置服务器'">
      <template #actions><el-tag type="info" effect="plain">当前服务器</el-tag></template>
      <el-alert
        type="info"
        :closable="false"
        title="权限策略说明"
        description="五类权限独立设置：禁止-拒绝所有操作，审批执行-逐次确认（内置及本机登记命令除外），完全允许-自动执行。命令命中明确敏感规则仍需审批，硬性禁止规则始终生效。未启用沙箱时命令以本机账号运行；启用后沙箱不可用时拒绝执行。" />
    </RuntimePanel>
    <RuntimePanel v-if="!workspaces.length" class="runtime-empty">
      <el-empty description="尚未添加本地工作区">
        <el-button type="primary" :icon="Plus" @click="showAdd = true">添加项目</el-button>
      </el-empty>
    </RuntimePanel>

    <div v-else class="workspace-grid">
      <article v-for="w in workspaces" :key="w.id" class="workspace-card">
        <div class="workspace-card-main">
          <div class="workspace-folder-icon" aria-hidden="true">
            <el-icon><FolderOpened /></el-icon>
          </div>
          <div class="workspace-identity">
            <div class="workspace-name">{{ w.name }}</div>
            <div class="workspace-path" :title="w.root">{{ w.root }}</div>
            <div v-if="w.authorized" class="workspace-path">
              {{ w.sandboxPolicy !== undefined ? '命令沙箱：已启用' : '命令沙箱：未启用' }}
            </div>
          </div>
          <div class="workspace-badges">
            <el-tag
              size="small"
              effect="light"
              :type="w.authorized && w.enabled ? 'success' : 'info'">
              {{ !w.authorized ? '未授权' : !w.enabled ? '已停用' : '已启用' }}
            </el-tag>
          </div>
          <el-dropdown
            trigger="click"
            placement="bottom-end"
            @command="(action: string) => onWorkspaceAction(action, w)">
            <el-button
              class="workspace-more"
              :icon="MoreFilled"
              circle
              text
              :aria-label="`管理 ${w.name} 的更多操作`" />
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="authorization" :icon="w.authorized ? Lock : Unlock">
                  {{ w.authorized ? '取消当前服务器授权' : '授权当前服务器' }}
                </el-dropdown-item>
                <el-dropdown-item v-if="w.authorized" command="enabled">
                  {{ w.enabled ? '停用工作区' : '启用工作区' }}
                </el-dropdown-item>
                <el-dropdown-item v-if="w.authorized" command="sandbox" :icon="Lock">
                  配置命令沙箱
                </el-dropdown-item>
                <el-dropdown-item
                  command="command"
                  :icon="Setting"
                  :disabled="!w.authorized || !w.enabled">
                  添加自定义命令
                </el-dropdown-item>
                <el-dropdown-item command="remove" :icon="Delete" divided class="workspace-danger">
                  从本地移除项目
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
        <div class="workspace-card-footer">
          <div class="workspace-policy-toolbar">
            <strong class="workspace-field-label">权限策略</strong>
            <div class="runtime-actions workspace-policy-actions">
              <el-button
                plain
                type="warning"
                size="small"
                :disabled="
                  !w.authorized ||
                  policyBusy.has(w.id) ||
                  permissions.every((item) => w.policies[item.key] === 'deny')
                "
                @click="changeAllPolicies(w, 'deny')">
                全部禁止
              </el-button>
              <el-button
                plain
                type="primary"
                size="small"
                :disabled="
                  !w.authorized ||
                  policyBusy.has(w.id) ||
                  permissions.every((item) => w.policies[item.key] === 'approval')
                "
                @click="changeAllPolicies(w, 'approval')">
                全部审批
              </el-button>
              <el-button
                plain
                type="danger"
                size="small"
                :disabled="
                  !w.authorized ||
                  policyBusy.has(w.id) ||
                  permissions.every((item) => w.policies[item.key] === 'allow')
                "
                @click="changeAllPolicies(w, 'allow')">
                全部允许
              </el-button>
            </div>
          </div>
          <div class="workspace-policy-grid">
            <div v-for="permission in permissions" :key="permission.key" class="policy-item">
              <strong class="workspace-field-label">{{ permission.name }}</strong>
              <span class="workspace-policy-description">{{ permission.description }}</span>
              <el-select
                :model-value="w.policies[permission.key]"
                :disabled="!w.authorized || policyBusy.has(w.id)"
                :aria-label="permission.name + '权限策略'"
                size="small"
                class="workspace-policy-select"
                @change="
                  (policy: 'deny' | 'approval' | 'allow') => changePolicy(w, permission.key, policy)
                ">
                <el-option label="禁止" value="deny" />
                <el-option label="审批执行" value="approval" />
                <el-option label="完全允许" value="allow" />
              </el-select>
            </div>
          </div>
          <div v-if="!w.authorized" class="workspace-card-actions">
            <el-button type="primary" :icon="Unlock" @click="toggleWorkspaceAuthorization(w)">
              授权访问
            </el-button>
          </div>
        </div>
        <div v-if="w.commands?.length" class="workspace-command-section">
          <div class="workspace-command-heading">
            <el-icon><CircleCheck /></el-icon>
            自定义命令
            <span>{{ w.commands.length }}</span>
          </div>
          <div v-for="cmd in w.commands" :key="cmd.id" class="workspace-command-row">
            <div class="workspace-command-details">
              <strong>{{ cmd.name }}</strong>
              <span class="workspace-command-code">
                {{ cmd.executable }} {{ cmd.args.join(' ') }}
              </span>
            </div>
            <div class="workspace-command-controls">
              <el-button text type="danger" size="small" @click="deleteCommand(w, cmd)">
                移除
              </el-button>
            </div>
          </div>
        </div>
      </article>
    </div>
  </RuntimePage>
  <SandboxSettingsDialog
    v-if="sandboxWorkspace"
    :key="sandboxWorkspace.serverId + ':' + sandboxWorkspace.id"
    :workspace="sandboxWorkspace"
    :policy="sandboxDraft"
    :loading="sandboxLoading"
    :saving="sandboxSaving"
    :error="sandboxError"
    :resources="sandboxResources"
    :discovering="sandboxDiscovering"
    @discover="discoverSandboxResources"
    @close="closeSandbox"
    @reset="loadSandboxDefaults"
    @save="saveSandbox" />
  <el-dialog
    :model-value="!!commandWorkspace"
    title="添加自定义命令"
    width="min(560px, 95vw)"
    @close="commandWorkspace = null">
    <el-alert
      title="登记命令仅用于快捷调用，不改变审批策略或安全规则。命令运行范围取决于工作区的沙箱配置。"
      type="warning"
      :closable="false"
      class="command-notice" />
    <el-form label-position="top" @submit.prevent="addCommand">
      <el-form-item label="命令 ID（英文小写，唯一）">
        <el-input v-model="commandId" placeholder="lint-check" maxlength="40" />
      </el-form-item>
      <el-form-item label="显示名称">
        <el-input v-model="commandName" placeholder="检查项目代码" maxlength="80" />
      </el-form-item>
      <el-form-item label="可执行程序">
        <el-input v-model="commandExecutable" placeholder="例如 pnpm、tsc 或绝对路径" />
      </el-form-item>
      <el-form-item label="固定参数（JSON 字符串数组）">
        <el-input v-model="commandArgs" type="textarea" :rows="3" placeholder='["--version"]' />
      </el-form-item>
      <div class="muted">
        不能配置 Shell 脚本文件。未启用沙箱时，命令可能访问工作区之外的文件，请仅添加可信程序。
      </div>
    </el-form>
    <template #footer>
      <el-button @click="commandWorkspace = null">取消</el-button>
      <el-button
        type="primary"
        :disabled="!commandId || !commandName || !commandExecutable"
        @click="addCommand">
        保存自定义命令
      </el-button>
    </template>
  </el-dialog>
  <el-dialog v-model="showAdd" title="添加本地工作区" width="min(520px,95vw)">
    <el-form label-position="top">
      <el-form-item label="项目文件夹绝对路径">
        <div class="directory-input">
          <el-input v-model="folder" placeholder="选择或输入项目文件夹路径" />
          <el-button @click="openBrowse(folder || undefined)">浏览目录</el-button>
        </div>
        <div class="runtime-field-hint">
          本地文件夹路径只保存在 Runtime 中；云端仅获取项目名称与权限。
        </div>
      </el-form-item>
      <el-form-item label="显示名称（可选）">
        <el-input v-model="folderName" placeholder="my-app" />
      </el-form-item>
    </el-form>
    <el-alert
      title="初始权限"
      description="当前服务器默认可以读取文件和 Git 信息。文件修改、Git 修改和命令执行默认禁止，可逐项调整。"
      type="info"
      :closable="false" />
    <template #footer>
      <el-button @click="showAdd = false">取消</el-button>
      <el-button type="primary" :disabled="!folder" @click="addWorkspace">授权此目录</el-button>
    </template>
  </el-dialog>
  <el-dialog
    :model-value="!!browse"
    title="选择本地项目目录"
    width="min(620px,95vw)"
    @close="browse = null">
    <template v-if="browse">
      <div class="muted directory-path">当前目录：{{ browse.path }}</div>
      <el-button class="directory-parent" @click="openBrowse(browse.parent)">上一级目录</el-button>
      <el-scrollbar max-height="330px">
        <button
          v-for="d in browse.entries"
          :key="d.path"
          class="directory-entry"
          type="button"
          @click="openBrowse(d.path)">
          <el-icon><FolderOpened /></el-icon>
          <span>{{ d.name }}</span>
        </button>
        <el-empty v-if="!browse.entries.length" description="没有子目录" />
      </el-scrollbar>
    </template>
    <template #footer>
      <el-button @click="browse = null">取消</el-button>
      <el-button type="primary" @click="pickDir">选择此目录</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.workspace-grid {
  display: grid;
  gap: 16px;
}
.workspace-card {
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-card);
  background: var(--ui-surface);
  overflow: hidden;
  transition: border-color 0.18s;
}
.workspace-card:hover {
  border-color: #c8d4e5;
}
.workspace-card-main {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: var(--runtime-panel-padding);
}
.workspace-folder-icon {
  height: 36px;
  width: 36px;
  flex: 0 0 36px;
  display: grid;
  place-items: center;
  border-radius: var(--ui-radius-card);
  background: #eff5ff;
  color: #3069df;
  font-size: 18px;
}
.workspace-identity {
  flex: 1;
  min-width: 0;
}
.workspace-name {
  font-size: var(--runtime-section-title-size);
  font-weight: 600;
  line-height: 1.5;
  color: #1c293e;
}
.workspace-path {
  font-size: 12px;
  line-height: 1.65;
  color: var(--ui-muted);
  overflow-wrap: anywhere;
  margin-top: 4px;
}
.workspace-badges {
  margin-top: 4px;
}
.workspace-more {
  flex: 0 0 auto;
  color: #738297;
  margin: 0;
}
.workspace-more:hover {
  color: #2563eb;
  background: #f1f5fb;
}
.workspace-card-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 16px;
  min-height: 32px;
  padding: 16px var(--runtime-panel-padding);
  background: var(--ui-nav);
  border-top: 1px solid #edf0f5;
}
.workspace-policy-toolbar {
  display: flex;
  flex: 1 1 100%;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  min-width: 0;
}
.workspace-policy-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.workspace-policy-actions .el-button {
  margin: 0;
}
.workspace-policy-grid {
  display: grid;
  flex: 1 1 100%;
  min-width: 0;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 134px), 1fr));
  gap: 16px;
}
.policy-item {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.workspace-field-label {
  color: var(--ui-muted);
  font-size: 12px;
  white-space: nowrap;
}
.workspace-policy-select {
  width: 100%;
}
.workspace-policy-description {
  font-size: 12px;
  color: var(--ui-muted);
}
.workspace-card-actions {
  flex-shrink: 0;
}
.workspace-card-actions .el-button {
  margin: 0;
}
.workspace-command-section {
  padding: 16px var(--runtime-panel-padding);
  border-top: 1px solid #edf0f5;
}
.workspace-command-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--ui-muted);
  font-size: 12px;
  font-weight: 600;
  margin-bottom: 8px;
}
.workspace-command-heading span {
  padding: 1px 6px;
  border-radius: var(--ui-radius-sm);
  background: #f0f3f8;
}
.workspace-command-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 0;
}
.workspace-command-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}
.workspace-command-row + .workspace-command-row {
  border-top: 1px solid #f0f2f6;
}
.workspace-command-details {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 4px;
  font-size: 13px;
}
.workspace-command-code {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 12px;
  color: var(--ui-muted);
  overflow-wrap: anywhere;
}

.command-notice {
  margin-bottom: 16px;
}
.directory-input {
  display: flex;
  width: 100%;
  gap: 8px;
  align-items: center;
}
.directory-path {
  overflow-wrap: anywhere;
}
.directory-parent {
  margin: 12px 0;
}
.directory-entry {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 12px;
  padding: 12px 8px;
  border: 0;
  border-bottom: 1px solid var(--ui-line);
  background: transparent;
  text-align: left;
  color: var(--ui-ink);
  cursor: pointer;
  overflow-wrap: anywhere;
}
.directory-entry:hover {
  background: var(--ui-selected);
}
@media (max-width: 760px) {
  .workspace-card-main {
    flex-wrap: wrap;
  }
  .workspace-identity {
    flex: 1 1 160px;
  }
  .workspace-policy-actions {
    margin-left: auto;
  }
  .workspace-badges {
    align-self: flex-start;
  }
  .workspace-card-actions {
    margin-left: auto;
  }
}
</style>
