<script setup lang="ts">
import { inject, onMounted, ref } from 'vue'

import { ElMessage } from 'element-plus'

import type { DeviceNotificationState, NotificationSettings } from '@rcm/protocol'

import { requestLocal } from '../../api/http'
import type { RuntimeContext } from '../../composables/use-runtime-console'

const ctx = inject<RuntimeContext>('runtime')!
const settings = ref<NotificationSettings>()
const state = ref<DeviceNotificationState>()
const busy = ref(false)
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
  try {
    const data = await requestLocal<Snapshot>('notifications', ctx.token.value)
    settings.value = data.settings
    state.value = data.state
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '读取通知设置失败')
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
  try {
    await requestLocal('notifications/test', ctx.token.value, 'POST')
    ElMessage.success('已提交测试通知，请查看系统通知中心')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '发送失败')
  }
}
onMounted(() => void load())
</script>

<template>
  <section>
    <h2>通知设置</h2>
    <p>管理本机原生通知、快捷审批和浏览器降级提醒。关闭浏览器不影响原生通知。</p>
    <el-alert
      v-if="!state?.available"
      type="warning"
      :closable="false"
      title="当前系统通知不可用"
      description="请确认 Windows/macOS 桌面会话和受支持的 Node.js 版本，检查操作系统通知权限。" />
    <el-alert
      v-else-if="!state.profileEnabled"
      type="info"
      :closable="false"
      title="当前服务器的通知已关闭"
      description="可在 Console 的设备管理中恢复当前服务器通知。" />
    <el-card v-loading="busy">
      <el-form v-if="settings" label-position="top">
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
        <el-form-item label="快捷审批">
          <el-switch
            v-model="settings.quickApproval"
            :disabled="!settings.enabled || !settings.approvalRequired" />
          <p class="hint">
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
        <div class="notification-actions">
          <el-button :disabled="!state?.enabled || !state.available" @click="test">
            发送测试通知
          </el-button>
          <el-button type="primary" :loading="busy" @click="save">保存设置</el-button>
        </div>
      </el-form>
    </el-card>
  </section>
</template>

<style scoped>
.notification-events {
  display: grid;
  grid-template-columns: repeat(2, minmax(180px, 1fr));
  gap: 8px;
}
.notification-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.hint {
  width: 100%;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  margin: 4px 0 0;
}
</style>
