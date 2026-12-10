<script setup lang="ts">
import { provide } from 'vue'

import { Bell, Connection, DocumentChecked, FolderOpened, Refresh } from '@element-plus/icons-vue'

import type { LocalSession } from './composables/use-local-session'
import { useRuntimeConsole } from './composables/use-runtime-console'
import { LOCAL_AUTH_RECOVERY } from './local-auth'

const props = defineProps<{ session: LocalSession }>()
const ctx = useRuntimeConsole(props.session)
provide('runtime', ctx)
const { token, authorizationExpired, launchPending, status, writeApprovals, refresh } = ctx
</script>
<template>
  <div class="runtime-shell">
    <aside class="runtime-sidebar">
      <div class="runtime-brand">
        <img class="mark" src="/logo-square.svg" alt="" width="32" height="32" />
        <div>
          Remote Code
          <small>本地 Runtime</small>
        </div>
      </div>
      <div class="runtime-nav-label">本地管理</div>
      <nav v-if="token" class="runtime-nav" aria-label="本地管理导航">
        <router-link to="/connection">
          <el-icon><Connection /></el-icon>
          <span>设备连接</span>
        </router-link>
        <router-link to="/workspaces">
          <el-icon><FolderOpened /></el-icon>
          <span>工作区</span>
        </router-link>
        <router-link to="/approvals">
          <el-icon><DocumentChecked /></el-icon>
          <span>操作审批</span>
          <el-badge v-if="writeApprovals.length" :value="writeApprovals.length" />
        </router-link>
        <router-link to="/notifications">
          <el-icon><Bell /></el-icon>
          <span>通知设置</span>
        </router-link>
      </nav>
      <div class="runtime-sidebar-foot">
        本机管理界面
        <span v-if="status.runtimeVersion">· v{{ status.runtimeVersion }}</span>
        <small>授权与审批由你掌控</small>
      </div>
    </aside>
    <div class="runtime-content">
      <header class="runtime-topbar">
        <div class="runtime-breadcrumb">
          本地控制中心
          <span>/</span>
          <strong>
            {{
              $route.path === '/workspaces'
                ? '工作区'
                : $route.path === '/approvals'
                  ? '操作审批'
                  : $route.path === '/notifications'
                    ? '通知设置'
                    : '设备连接'
            }}
          </strong>
        </div>
        <div class="runtime-header-actions">
          <el-tag v-if="token" :type="status.online ? 'success' : 'info'" effect="plain">
            {{
              status.paused
                ? '连接已暂停'
                : !status.paired
                  ? '未绑定服务器'
                  : status.online
                    ? '服务器已连接'
                    : '服务器未连接'
            }}
          </el-tag>
          <el-button v-if="token" :icon="Refresh" aria-label="刷新本地状态" @click="refresh">
            刷新
          </el-button>
        </div>
      </header>
      <main class="runtime-main">
        <el-alert
          v-if="launchPending && !token"
          type="info"
          title="正在验证本地启动链接…"
          :closable="false" />
        <el-alert
          v-else-if="!token"
          type="error"
          :title="authorizationExpired ? '本地管理凭据已失效' : '请使用本地管理链接打开'"
          :description="
            authorizationExpired
              ? LOCAL_AUTH_RECOVERY
              : '请在当前 Runtime 终端输入 o 并回车打开管理页面，或输入 l 获取新链接。非交互运行请使用当前启动时打印的完整链接。'
          "
          :closable="false" />
        <router-view v-else />
      </main>
    </div>
  </div>
</template>
