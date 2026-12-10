<script setup lang="ts">
import { inject } from 'vue'

import {
  Connection,
  CopyDocument,
  Delete,
  EditPen,
  Plus,
  Refresh,
  VideoPause,
  VideoPlay,
} from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'

import RuntimePage from '../../components/RuntimePage.vue'
import RuntimePanel from '../../components/RuntimePanel.vue'
import type { RuntimeContext } from '../../composables/use-runtime-console'

const {
  status,
  refresh,
  showAddServer,
  serverName,
  serverGateway,
  serverBusy,
  addServer,
  activateServer,
  renameServer,
  removeServer,
  toggleConnection,
  startPair,
  finishPair,
  pairing,
  unpair,
} = inject<RuntimeContext>('runtime')!
function openActivationPage() {
  if (pairing.value?.activationUrl) window.open(pairing.value.activationUrl, '_blank', 'noopener')
}
async function copyPairingCode() {
  const code = pairing.value?.code
  if (!code) return
  try {
    await navigator.clipboard.writeText(code)
    ElMessage.success('配对码已复制')
  } catch {
    ElMessage.error('复制失败，请选中配对码手动复制')
  }
}
</script>
<template>
  <RuntimePage
    title="设备连接"
    description="管理本机与各服务器的配对、连接及设备绑定。同一时间连接一个服务器。">
    <template #actions>
      <el-button type="primary" :icon="Plus" :disabled="serverBusy" @click="showAddServer = true">
        添加服务器
      </el-button>
    </template>
    <RuntimePanel title="服务器列表" description="各服务器独立保存配对状态和工作区授权。">
      <el-empty v-if="!status.servers.length" description="尚未配置服务器" />
      <ul v-else class="server-list">
        <li
          v-for="server in status.servers"
          :key="server.id"
          class="server-row"
          :class="{ 'server-current': server.id === status.serverId }">
          <div class="server-symbol" aria-hidden="true">
            <el-icon><Connection /></el-icon>
          </div>
          <div class="server-info">
            <div class="row server-name">
              <strong>{{ server.name }}</strong>
              <el-tag v-if="server.id === status.serverId" size="small">当前服务器</el-tag>
            </div>
            <div class="server-url">{{ server.gateway }}</div>
            <div class="server-meta">
              {{ server.paired ? '配对已保存' : '尚未配对' }} ·
              {{ server.workspaceCount }} 个授权工作区
            </div>
          </div>
          <div class="runtime-actions server-actions">
            <el-button
              v-if="server.id !== status.serverId"
              :disabled="serverBusy"
              @click="activateServer(server)">
              切换
            </el-button>
            <el-button
              text
              :icon="EditPen"
              :disabled="serverBusy"
              :aria-label="`重命名 ${server.name}`"
              @click="renameServer(server)" />
            <el-button
              text
              type="danger"
              :icon="Delete"
              :disabled="serverBusy || status.servers.length < 2"
              :aria-label="`移除 ${server.name}`"
              @click="removeServer(server)" />
          </div>
        </li>
      </ul>
    </RuntimePanel>
    <RuntimePanel :title="status.serverName || '当前服务器'" :description="status.gateway">
      <template #actions>
        <el-tag :type="status.online ? 'success' : 'info'">
          {{
            status.paused
              ? '已暂停'
              : status.online
                ? '已连接'
                : status.paired
                  ? '等待连接'
                  : '待配对'
          }}
        </el-tag>
      </template>
      <el-alert
        v-if="status.connectionError"
        type="error"
        :closable="false"
        :title="status.connectionError" />
      <div v-if="status.paired" class="binding-details">
        <p class="muted">
          设备：{{ status.name }}
          <span class="device-id">{{ status.deviceId }}</span>
        </p>
        <p class="muted">切换服务器或暂停连接都会保留绑定，重新启动后仍可恢复。</p>
        <div class="runtime-actions binding-actions">
          <el-button
            :icon="status.paused ? VideoPlay : VideoPause"
            :disabled="serverBusy"
            @click="toggleConnection">
            {{ status.paused ? '恢复连接' : '暂停连接' }}
          </el-button>
          <el-button text type="danger" :disabled="serverBusy" @click="unpair()">
            解除绑定
          </el-button>
          <el-button
            v-if="!status.online"
            text
            type="danger"
            :disabled="serverBusy"
            @click="unpair(true)">
            仅清除本地绑定
          </el-button>
          <el-button text :icon="Refresh" :disabled="serverBusy" @click="refresh">
            刷新状态
          </el-button>
        </div>
      </div>
      <div v-else class="binding-details">
        <p class="muted">
          在此服务器配对一次后即可保存设备身份。其他服务器的绑定与工作区权限独立保留。
        </p>
        <el-button type="primary" :icon="Connection" :loading="serverBusy" @click="startPair">
          {{ pairing ? '重新显示配对码' : '生成配对码' }}
        </el-button>
        <div v-if="pairing" class="pairing-panel">
          <div class="muted">请在 {{ status.serverName }} 对应的平台确认此配对码</div>
          <div class="pairing-code-row">
            <span class="pairing-code">{{ pairing.code }}</span>
            <el-button
              text
              :icon="CopyDocument"
              aria-label="复制配对码"
              title="复制配对码"
              @click="copyPairingCode" />
          </div>
          <div class="row binding-actions">
            <el-button @click="openActivationPage">打开平台授权页面</el-button>
            <el-button type="primary" :loading="serverBusy" @click="finishPair">
              我已确认，完成绑定
            </el-button>
          </div>
        </div>
      </div>
    </RuntimePanel>
  </RuntimePage>
  <el-dialog v-model="showAddServer" title="添加服务器" width="min(500px, 95vw)">
    <el-form label-position="top" @submit.prevent="addServer">
      <el-form-item label="名称（可选）">
        <el-input v-model="serverName" placeholder="例如：本地开发、远程环境" maxlength="80" />
      </el-form-item>
      <el-form-item label="服务器地址">
        <el-input
          v-model="serverGateway"
          placeholder="http://localhost:3000 或 https://rcm.example.com" />
      </el-form-item>
      <p class="muted">填写服务器根地址，无需 /mcp。新增服务器默认不获得已有工作区的访问权限。</p>
    </el-form>
    <template #footer>
      <el-button @click="showAddServer = false">取消</el-button>
      <el-button
        type="primary"
        :loading="serverBusy"
        :disabled="!serverGateway.trim()"
        @click="addServer">
        保存并切换
      </el-button>
    </template>
  </el-dialog>
</template>
<style scoped>
.server-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.server-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 16px 0;
  border-top: 1px solid var(--el-border-color-lighter);
}
.server-row:last-child {
  padding-bottom: 0;
}
.server-symbol {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  flex-shrink: 0;
  border-radius: var(--ui-radius-card);
  background: var(--el-fill-color-light);
  color: var(--el-text-color-secondary);
  font-size: 20px;
}
.server-current .server-symbol {
  color: var(--el-color-primary);
  background: var(--ui-selected);
}
.server-info {
  min-width: 0;
  flex: 1;
}
.server-name {
  flex-wrap: wrap;
  gap: 8px;
}
.server-url {
  margin-top: 4px;
  font-size: 13px;
  color: var(--ui-muted);
  overflow-wrap: anywhere;
}
.server-meta {
  margin-top: 4px;
  color: var(--ui-muted);
  font-size: 12px;
}
.server-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.server-actions .el-button + .el-button {
  margin-left: 0;
}
.binding-details {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
}
.binding-details p {
  overflow-wrap: anywhere;
  margin: 0;
}
.binding-actions {
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 4px;
  justify-content: flex-end;
  width: 100%;
}
.binding-actions .el-button + .el-button {
  margin-left: 0;
}
.device-id {
  display: block;
  margin-top: 4px;
  font-family: ui-monospace, Consolas, monospace;
  font-size: 12px;
}
.pairing-panel {
  width: 100%;
  padding: 16px;
  border-radius: var(--ui-radius-card);
  background: var(--el-color-primary-light-9);
}
.pairing-code-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin: 12px 0 16px;
}
.pairing-code {
  overflow-wrap: anywhere;
  font-size: 28px;
  font-weight: 700;
  letter-spacing: 3px;
}
@media (max-width: 600px) {
  .server-row {
    flex-wrap: wrap;
    gap: 12px;
  }
  .server-actions {
    width: 100%;
    justify-content: flex-end;
  }
}
</style>
