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

import type { RuntimeContext } from '../../composables/use-runtime-console'
import type { CommandView } from '../../types/runtime'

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
  commandFailureNotification,
  commandNotificationBusy,
  showCommandForm,
  addCommand,
  updateCommandFailureNotification,
  deleteCommand,
  remove,
} = inject<RuntimeContext>('runtime')!

/** 自定义命令可继承语言预设，也可覆盖自动执行的普通失败通知方式。 */
const commandNotificationOptions = [
  { label: '按内置预设', value: 'auto' },
  { label: '静默普通失败', value: 'quiet' },
  { label: '通知普通失败', value: 'notify' },
] as const

const permissions = [
  { key: 'fileRead', name: '文件读取', description: '浏览、搜索、读取与预览' },
  { key: 'fileWrite', name: '文件修改', description: '创建、写入、移动与删除' },
  { key: 'gitRead', name: 'Git 读取', description: '状态、差异与提交历史' },
  { key: 'gitWrite', name: 'Git 修改', description: '暂存与本地提交' },
  { key: 'command', name: '命令执行', description: '查看清单与运行命令' },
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
  <section class="card workspace-page">
    <header class="workspace-page-header">
      <div class="workspace-heading">
        <h1>本地工作区</h1>
        <div class="workspace-server">
          当前服务器
          <strong>{{ status.serverName }}</strong>
          <span>·</span>
          {{ status.gateway }}
        </div>
      </div>
      <el-button type="primary" :icon="Plus" @click="showAdd = true">添加项目</el-button>
    </header>
    <p class="workspace-description">
      五类权限独立设置：禁止-拒绝所有操作，审批执行-逐次确认，完全允许-自动执行正常操作。风险不确定或较高的命令仍须审批，安全禁止规则始终生效。
    </p>

    <el-empty v-if="!workspaces.length" description="尚未添加本地工作区" />

    <div v-else class="workspace-grid">
      <article v-for="w in workspaces" :key="w.id" class="workspace-card">
        <div class="workspace-card-main">
          <div class="workspace-folder-icon" aria-hidden="true">
            <el-icon><FolderOpened /></el-icon>
          </div>
          <div class="workspace-identity">
            <div class="workspace-name">{{ w.name }}</div>
            <div class="workspace-path" :title="w.root">{{ w.root }}</div>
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
            <div class="workspace-policy-actions">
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
              <el-select
                :model-value="cmd.failureNotification ?? 'auto'"
                :disabled="commandNotificationBusy.has(w.id)"
                :aria-label="cmd.name + '的失败通知'"
                size="small"
                class="workspace-command-notification"
                @change="
                  (value: NonNullable<CommandView['failureNotification']>) =>
                    updateCommandFailureNotification(w, cmd, value)
                ">
                <el-option
                  v-for="option in commandNotificationOptions"
                  :key="option.value"
                  :label="option.label"
                  :value="option.value" />
              </el-select>
              <el-button text type="danger" size="small" @click="deleteCommand(w, cmd)">
                移除
              </el-button>
            </div>
          </div>
        </div>
      </article>
    </div>
  </section>
  <el-dialog
    :model-value="!!commandWorkspace"
    title="添加自定义命令"
    width="min(560px, 95vw)"
    @close="commandWorkspace = null">
    <el-alert
      title="登记命令仅用于快捷调用，不改变审批策略或安全规则。命令以本机账号权限运行，可访问项目外文件与网络。"
      type="warning"
      :closable="false"
      style="margin-bottom: 16px" />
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
      <el-form-item label="Bot 失败通知">
        <el-select v-model="commandFailureNotification">
          <el-option
            v-for="option in commandNotificationOptions"
            :key="option.value"
            :label="option.label"
            :value="option.value" />
        </el-select>
        <div class="fine">
          内置预设覆盖 JavaScript、Java、Go 和 Python
          的常见验证命令。此设置仅影响自动执行后返回非零退出码的通知。
        </div>
      </el-form-item>
      <div class="muted">
        不能配置 Shell
        脚本文件。命令运行时可能访问工作区之外的文件，务必使用低权限账户，并只添加可信程序。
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
        <div class="row" style="width: 100%">
          <el-input v-model="folder" placeholder="选择或输入项目文件夹路径" />
          <el-button @click="openBrowse(folder || undefined)">浏览目录</el-button>
        </div>
        <div class="fine">本地文件夹路径只保存在 Runtime 中；云端仅获取项目名称与权限。</div>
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
      <div class="muted" style="word-break: break-all">当前目录：{{ browse.path }}</div>
      <el-button style="margin: 14px 0" @click="openBrowse(browse.parent)">上一级目录</el-button>
      <el-scrollbar max-height="330px">
        <div
          v-for="d in browse.entries"
          :key="d.path"
          class="project row"
          style="cursor: pointer"
          @click="openBrowse(d.path)">
          <el-icon><FolderOpened /></el-icon>
          <span>{{ d.name }}</span>
        </div>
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
.workspace-page {
  padding: 30px;
}
.workspace-page-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 20px;
}
.workspace-heading {
  min-width: 0;
}
.workspace-heading h1 {
  font-size: 22px;
  font-weight: 750;
  margin: 0 0 10px;
  letter-spacing: -0.02em;
}
.workspace-server {
  color: #7b8798;
  font-size: 12px;
  overflow-wrap: anywhere;
  line-height: 1.6;
}
.workspace-server strong {
  color: #52647b;
  font-weight: 600;
}
.workspace-server span {
  margin: 0 5px;
}
.workspace-description {
  margin: 4px 0 16px;
  color: #8290a3;
  font-size: 13px;
  line-height: 1.6;
}
.workspace-grid {
  display: grid;
  gap: 14px;
}
.workspace-card {
  border: 1px solid #e7ecf3;
  border-radius: 12px;
  background: #fff;
  overflow: hidden;
  transition:
    border-color 0.18s,
    box-shadow 0.18s;
}
.workspace-card:hover {
  border-color: #d5e0ef;
  box-shadow: 0 5px 20px rgba(28, 48, 84, 0.045);
}
.workspace-card-main {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 20px 20px 19px;
}
.workspace-folder-icon {
  height: 44px;
  width: 44px;
  flex: 0 0 44px;
  display: grid;
  place-items: center;
  border-radius: 11px;
  background: #eff5ff;
  color: #3069df;
  font-size: 21px;
}
.workspace-identity {
  flex: 1;
  min-width: 0;
  padding-top: 1px;
}
.workspace-name {
  font-size: 16px;
  font-weight: 700;
  line-height: 1.5;
  color: #1c293e;
}
.workspace-path {
  font-size: 12px;
  line-height: 1.65;
  color: #8290a3;
  overflow-wrap: anywhere;
  margin-top: 4px;
}
.workspace-badges {
  padding-top: 5px;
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
  padding: 12px 20px;
  background: #fafbfe;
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
  height: 28px;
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
  gap: 6px;
  min-width: 0;
}
.workspace-field-label {
  color: #64748b;
  font-size: 12px;
  white-space: nowrap;
}
.workspace-policy-select {
  width: 100%;
}
.workspace-policy-description {
  font-size: 12px;
  color: #99a4b4;
}
.workspace-card-actions {
  flex-shrink: 0;
}
.workspace-card-actions .el-button {
  margin: 0;
}
.workspace-command-section {
  padding: 14px 20px 16px;
  border-top: 1px solid #edf0f5;
}
.workspace-command-heading {
  display: flex;
  align-items: center;
  gap: 7px;
  color: #64748b;
  font-size: 12px;
  font-weight: 600;
  margin-bottom: 6px;
}
.workspace-command-heading span {
  padding: 1px 6px;
  border-radius: 9px;
  background: #f0f3f8;
}
.workspace-command-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 0;
}
.workspace-command-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}
.workspace-command-notification {
  width: 128px;
}
.workspace-command-row + .workspace-command-row {
  border-top: 1px solid #f0f2f6;
}
.workspace-command-details {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 3px;
  font-size: 13px;
}
.workspace-command-code {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 11px;
  color: #8793a5;
  overflow-wrap: anywhere;
}
@media (max-width: 650px) {
  .workspace-page {
    padding: 18px;
  }
  .workspace-page-header {
    align-items: center;
  }
  .workspace-page-header > .el-button {
    flex-shrink: 0;
  }
  .workspace-description {
    margin: 16px 0 20px;
  }
  .workspace-card-main {
    padding: 16px;
    gap: 11px;
    flex-wrap: wrap;
  }
  .workspace-folder-icon {
    width: 38px;
    height: 38px;
    flex-basis: 38px;
    font-size: 18px;
  }
  .workspace-identity {
    flex-basis: calc(100% - 100px);
  }
  .workspace-badges {
    padding-left: 49px;
    padding-top: 0;
  }
  .workspace-more {
    margin-left: auto;
  }
  .workspace-card-footer {
    padding: 12px 16px;
    flex-wrap: wrap;
  }
  .workspace-card-actions {
    margin-left: auto;
  }
  .workspace-command-section {
    padding: 12px 16px;
  }
}
@media (max-width: 400px) {
  .workspace-page-header {
    align-items: flex-start;
    flex-direction: column;
  }
  .workspace-card-footer {
    align-items: stretch;
    flex-direction: column;
  }
  .workspace-card-actions,
  .workspace-card-actions .el-button {
    width: 100%;
  }
}
</style>

<style scoped>
.workspace-page {
  background: transparent;
  border: 0;
  padding: 0 !important;
  box-shadow: none;
}
.workspace-heading h1 {
  font-size: 23px;
  font-weight: 650;
  margin-bottom: 6px;
}
.workspace-description,
.workspace-server,
.workspace-path {
  color: var(--ui-muted);
}
.workspace-card {
  border-radius: 8px;
  border-color: var(--ui-line);
}
.workspace-card:hover {
  box-shadow: none;
  border-color: #c8d4e5;
}
.workspace-folder-icon {
  width: 36px;
  height: 36px;
  flex-basis: 36px;
  border-radius: 7px;
  font-size: 18px;
}
.workspace-name {
  font-size: 15px;
  font-weight: 600;
}
.workspace-card-main {
  padding: 20px;
}
.workspace-card-footer {
  background: #f8f9fb;
}
.workspace-command-code,
.workspace-policy-description {
  color: var(--ui-muted);
}
@media (max-width: 760px) {
  .workspace-heading h1 {
    font-size: 21px;
  }
  .workspace-card-main {
    padding: 16px;
    flex-wrap: wrap;
  }
  .workspace-card-footer {
    padding: 16px;
    flex-wrap: wrap;
  }
}
</style>
