<script setup lang="ts">
import { computed, inject, onMounted, ref, watch } from 'vue'

import { ElMessage } from 'element-plus'

import type {
  DeviceNotificationState,
  NotificationDiagnostic,
  NotificationSettings,
} from '@rcm/protocol'

import { requestLocal } from '../../api/http'
import RuntimePage from '../../components/RuntimePage.vue'
import RuntimePanel from '../../components/RuntimePanel.vue'
import type { RuntimeContext } from '../../composables/use-runtime-console'

const ctx = inject<RuntimeContext>('runtime')!
const settings = ref<NotificationSettings>()
const state = ref<DeviceNotificationState>()
const busy = ref(false)
const loading = ref(false)
const testing = ref(false)
const loadError = ref('')
const checking = ref(false)
const diagnostic = computed(() => state.value?.diagnostic)
const reasons: Record<NotificationDiagnostic['code'], string> = {
  AVAILABLE: '通知组件已就绪；实际显示仍取决于桌面会话、系统权限及勿扰模式。',
  UNKNOWN: '通知组件尚未初始化。启用系统通知或点击重新检测后尝试初始化。',
  UNSUPPORTED_PLATFORM: '当前操作系统不支持原生系统通知，请使用浏览器或 Bot 通知。',
  UNSUPPORTED_NODE_VERSION:
    '当前 Node.js 版本不满足原生通知要求，核心功能不受影响。若需启用通知，请升级 Node.js、重新安装依赖并重启 Runtime。',
  PROVIDER_LOAD_FAILED: '可选通知组件加载失败或未安装，请在受支持的 Node.js 环境重新安装依赖。',
  PROVIDER_INIT_FAILED: '通知组件初始化失败，请检查系统环境和组件安装。',
  NOTIFICATION_SEND_FAILED: '系统通知发送失败，请检查桌面会话、系统权限和通知中心设置。',
  DESKTOP_SESSION_UNAVAILABLE: '未检测到可用桌面会话，请在已登录的桌面用户会话中启动 Runtime。',
  PERMISSION_DENIED: '系统通知权限被拒绝，请在操作系统设置中允许通知。',
  STOPPED: '通知服务已停止，请重新启动 Runtime。',
}
const description = computed(() =>
  diagnostic.value ? reasons[diagnostic.value.code] : '当前 Runtime 未提供详细诊断信息。',
)
watch(
  () => ctx.status.value.notifications,
  (value) => {
    if (value) state.value = value
  },
)
async function refreshDiagnostic() {
  checking.value = true
  try {
    const data = await requestLocal<{ state: DeviceNotificationState }>(
      'notifications/refresh',
      ctx.token.value,
      'POST',
    )
    state.value = data.state
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '重新检测失败')
  } finally {
    checking.value = false
  }
}
const items = [
  ['approvalRequired', '操作等待审批'],
  ['approvalResult', '审批操作结果'],
  ['securityBlocked', '安全规则拦截'],
  ['taskResult', 'AI 任务最终结果'],
  ['deviceRevoked', '设备绑定失效'],
  ['connectionChanged', '连接状态变化'],
  ['commandFailed', '自动执行命令失败'],
] as const
type Snapshot = { settings: NotificationSettings; state: DeviceNotificationState }

async function load() {
  loading.value = true
  loadError.value = ''
  try {
    const data = await requestLocal<Snapshot>('notifications', ctx.token.value)
    settings.value = data.settings
    state.value = data.state
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : '读取通知设置失败'
  } finally {
    loading.value = false
  }
}

async function save() {
  if (!settings.value) return
  busy.value = true
  try {
    const data = await requestLocal<Snapshot>(
      'notifications',
      ctx.token.value,
      'PATCH',
      settings.value,
    )
    settings.value = data.settings
    state.value = data.state
    ElMessage.success('通知设置已保存')
    await ctx.refresh()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '保存失败')
  } finally {
    busy.value = false
  }
}
async function test() {
  testing.value = true
  try {
    await requestLocal('notifications/test', ctx.token.value, 'POST')
    ElMessage.success('已提交测试通知，请查看系统通知中心')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '发送失败')
  } finally {
    testing.value = false
  }
}
onMounted(() => void load())
</script>

<template>
  <RuntimePage
    title="通知设置"
    description="管理本机原生通知、快捷审批和浏览器降级提醒。关闭浏览器不影响原生通知。">
    <template #actions>
      <el-button
        :loading="testing"
        :disabled="!state?.enabled || !state.available || busy"
        @click="test">
        发送测试通知
      </el-button>
      <el-button type="primary" :loading="busy" :disabled="!settings || loading" @click="save">
        保存设置
      </el-button>
    </template>
    <RuntimePanel v-if="state" title="系统通知诊断" description="检查系统通知组件及当前运行环境。">
      <template #actions>
        <el-button :loading="checking" @click="refreshDiagnostic">重新检测</el-button>
      </template>
      <el-alert
        :type="state.available ? 'success' : 'warning'"
        :closable="false"
        :title="
          state.available
            ? '系统通知组件已就绪'
            : diagnostic?.code === 'UNKNOWN'
              ? '系统通知尚未初始化'
              : '当前系统通知不可用'
        "
        :description="description" />
      <el-descriptions v-if="diagnostic" :column="2" class="diagnostic-details" border>
        <el-descriptions-item label="操作系统">
          {{ diagnostic.platform }} / {{ diagnostic.arch }}
        </el-descriptions-item>
        <el-descriptions-item label="Node.js 版本">
          {{ diagnostic.nodeVersion }}
        </el-descriptions-item>
        <el-descriptions-item label="支持版本">{{ diagnostic.nodeRange }}</el-descriptions-item>
        <el-descriptions-item v-if="diagnostic.branding" label="应用身份">
          {{
            diagnostic.branding === 'registered'
              ? 'RCM Runtime（已配置）'
              : diagnostic.branding === 'default'
                ? '系统组件默认身份'
                : '未验证'
          }}
        </el-descriptions-item>
        <el-descriptions-item label="状态码">{{ diagnostic.code }}</el-descriptions-item>
        <el-descriptions-item label="桌面会话">未验证</el-descriptions-item>
        <el-descriptions-item label="通知权限">未验证，请发送测试通知</el-descriptions-item>
        <el-descriptions-item v-if="diagnostic.retryAt" label="自动重新检测">
          {{ new Date(diagnostic.retryAt).toLocaleTimeString() }}
        </el-descriptions-item>
      </el-descriptions>
    </RuntimePanel>
    <el-alert
      v-if="state && !state.profileEnabled"
      type="info"
      :closable="false"
      title="当前服务器的通知已关闭"
      description="可在 Console 的设备管理中恢复当前服务器通知。" />
    <RuntimePanel title="通知偏好" description="设置本机提醒方式与通知事件；修改后点击保存设置。">
      <el-skeleton v-if="loading" animated :rows="5" />
      <el-alert v-else-if="loadError" type="error" :title="loadError" :closable="false" />
      <div v-if="!loading && loadError" class="runtime-actions">
        <el-button @click="load">重新加载</el-button>
      </div>
      <el-form
        v-if="settings && !loading && !loadError"
        v-loading="busy"
        label-position="top"
        class="notification-form"
        :disabled="busy">
        <el-form-item label="本机系统通知"><el-switch v-model="settings.enabled" /></el-form-item>
        <el-form-item label="通知事件">
          <div class="notification-events">
            <el-checkbox
              v-for="[key, label] in items"
              :key="key"
              v-model="settings[key]"
              :disabled="!settings.enabled">
              {{ label }}
            </el-checkbox>
          </div>
        </el-form-item>
        <el-form-item label="显示审批详情">
          <el-switch
            v-model="settings.showApprovalDetails"
            :disabled="!settings.enabled || !settings.approvalRequired" />
          <p class="runtime-field-hint">
            开启后系统通知会展示命令摘要或文件相对路径（可能显示在锁屏）。敏感信息识别并不保证覆盖所有情况；请按需开启。关闭后，仅展示操作类型，需查看详情才能批准有具体参数的操作。
          </p>
        </el-form-item>
        <el-form-item label="快捷审批">
          <el-switch
            v-model="settings.quickApproval"
            :disabled="!settings.enabled || !settings.approvalRequired" />
          <p class="runtime-field-hint">
            仅在通知中能够完整确认的低风险操作允许批准；其他操作请进入审批页面。锁屏通知可能可见，请谨慎开启。
          </p>
        </el-form-item>
        <el-form-item label="通知提示音">
          <el-switch v-model="settings.sound" :disabled="!settings.enabled" />
        </el-form-item>
        <el-form-item label="浏览器降级提醒">
          <el-switch v-model="settings.browserFallback" />
          <el-button
            text
            :disabled="!ctx.notificationSupported || ctx.notificationPermission.value !== 'default'"
            @click="ctx.enableNotifications">
            {{ ctx.notificationLabel.value }}
          </el-button>
        </el-form-item>
      </el-form>
    </RuntimePanel>
  </RuntimePage>
</template>

<style scoped>
.diagnostic-details {
  overflow-wrap: anywhere;
}
.notification-form {
  min-width: 0;
}
.notification-events {
  display: grid;
  width: 100%;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr));
  gap: 8px 16px;
}
.notification-events :deep(.el-checkbox) {
  margin-right: 0;
  white-space: normal;
  height: auto;
  min-height: 32px;
}
.notification-form :deep(.el-form-item:last-child) {
  margin-bottom: 0;
}
@media (max-width: 760px) {
  .diagnostic-details :deep(.el-descriptions__body) {
    overflow-x: auto;
  }
}
</style>
