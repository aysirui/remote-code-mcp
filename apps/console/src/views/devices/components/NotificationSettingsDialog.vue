<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import { Bell, Refresh } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'

import type { DeviceNotificationState } from '@rcm/protocol'

import { request } from '../../../api'

const props = defineProps<{ modelValue: boolean; deviceId?: string }>()
const emit = defineEmits<{ 'update:modelValue': [boolean]; saved: [] }>()
type Snapshot = { desired: boolean; state?: DeviceNotificationState; pending: boolean }
const snapshot = ref<Snapshot>()
const enabled = ref(true)
const busy = ref(false)
const diagnostic = computed(() => snapshot.value?.state?.diagnostic)
const environment = computed(() => diagnostic.value?.environment)
const permissionLabel = computed(() =>
  environment.value
    ? {
        allowed: '系统允许通知',
        denied: '系统已禁止通知',
        unknown: '无法确认',
        unsupported: '当前适配器不支持自动查询',
      }[environment.value.permission]
    : '未提供检测结果',
)
// 正常状态只显示权限标签；被禁止时展示具体原因，不直接渲染系统原始枚举。
const permissionHint = computed(() => {
  const value = environment.value
  if (value?.permission !== 'denied' || !value.permissionReason) return ''
  return {
    Enabled: '',
    DisabledForApplication: '当前应用的通知权限已关闭',
    DisabledForUser: '当前用户的系统通知已关闭',
    DisabledByGroupPolicy: '系统组策略禁止发送通知',
    DisabledByManifest: '应用清单配置不允许发送通知',
  }[value.permissionReason]
})
const sessionLabel = computed(() =>
  environment.value
    ? {
        interactive: '交互会话已连接',
        unavailable: '当前会话不可用',
        'console-user': '当前用户在控制台登录（不保证显示）',
        unknown: '无法确认桌面会话',
        unsupported: '当前平台不支持检测',
      }[environment.value.desktopSession]
    : '未提供检测结果',
)
let revision = 0

async function refreshSnapshot() {
  const id = props.deviceId
  if (!id || busy.value) return
  const current = revision
  busy.value = true
  try {
    const result = await request<Snapshot>('/api/me/devices/' + id + '/notifications')
    if (current === revision) snapshot.value = result
  } catch (error) {
    if (current === revision) ElMessage.error(error instanceof Error ? error.message : '加载失败')
  } finally {
    if (current === revision) busy.value = false
  }
}
watch(
  () => [props.modelValue, props.deviceId] as const,
  async ([open, id]) => {
    const current = ++revision
    snapshot.value = undefined
    if (!open || !id) {
      busy.value = false
      return
    }
    busy.value = true
    try {
      const result = await request<Snapshot>('/api/me/devices/' + id + '/notifications')
      if (current !== revision) return
      snapshot.value = result
      enabled.value = result.desired
    } catch (error) {
      if (current === revision) ElMessage.error(error instanceof Error ? error.message : '加载失败')
    } finally {
      if (current === revision) busy.value = false
    }
  },
  { immediate: true },
)
async function save() {
  if (!props.deviceId || !snapshot.value) return
  const current = revision
  busy.value = true
  try {
    const result = await request<Snapshot>(
      '/api/me/devices/' + props.deviceId + '/notifications',
      'PATCH',
      { enabled: enabled.value },
    )
    if (current !== revision) return
    snapshot.value = result
    enabled.value = result.desired
    ElMessage.success(result.pending ? '已保存，等待 Runtime 同步' : '通知配置已保存')
    emit('saved')
  } catch (error) {
    if (current === revision) ElMessage.error(error instanceof Error ? error.message : '保存失败')
  } finally {
    if (current === revision) busy.value = false
  }
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    title="系统通知设置"
    width="min(600px, 95vw)"
    @update:model-value="emit('update:modelValue', $event)">
    <div v-loading="busy" class="notification-settings">
      <template v-if="snapshot">
        <section class="notification-summary">
          <div class="notification-row">
            <el-icon class="notification-icon" aria-hidden="true"><Bell /></el-icon>
            <div class="notification-copy">
              <strong>接收当前服务器的系统通知</strong>
              <p>需在 Runtime 开启系统通知。快捷审批仅可在本机设置。</p>
            </div>
            <el-switch v-model="enabled" :disabled="busy" aria-label="接收当前服务器的系统通知" />
          </div>
          <!-- 开关是待保存的选择，实际状态只展示设备上报的结果。 -->
          <div class="notification-row effective-state" aria-live="polite">
            <span>实际生效状态</span>
            <el-tag v-if="snapshot.pending" type="warning">等待同步</el-tag>
            <el-tag v-else-if="!snapshot.state" type="info">设备离线或版本不支持</el-tag>
            <el-tag v-else-if="!snapshot.state.available" type="warning">当前环境不可用</el-tag>
            <el-tag v-else-if="!snapshot.state.localEnabled" type="info">本机总开关已关闭</el-tag>
            <el-tag v-else :type="snapshot.state.enabled ? 'success' : 'info'">
              {{ snapshot.state.enabled ? '已开启' : '已关闭' }}
            </el-tag>
          </div>
        </section>
        <section>
          <div class="notification-row diagnostic-heading">
            <strong>本机诊断信息</strong>
            <el-button
              type="primary"
              link
              :icon="Refresh"
              :disabled="busy"
              @click="refreshSnapshot">
              刷新诊断信息
            </el-button>
          </div>
          <dl v-if="diagnostic" class="diagnostic-list">
            <div>
              <dt>系统通知权限</dt>
              <dd>
                <span
                  :class="{
                    'permission-allowed': environment?.permission === 'allowed',
                    'permission-denied': environment?.permission === 'denied',
                  }">
                  {{ permissionLabel }}
                </span>
                <p v-if="permissionHint">{{ permissionHint }}</p>
              </dd>
            </div>
            <div v-if="diagnostic.componentReady !== undefined">
              <dt>通知组件</dt>
              <dd>{{ diagnostic.componentReady ? '已就绪' : '未就绪' }}</dd>
            </div>
            <div>
              <dt>桌面会话</dt>
              <dd>{{ sessionLabel }}</dd>
            </div>
            <div>
              <dt>状态码</dt>
              <dd>
                <code>{{ diagnostic.code }}</code>
              </dd>
            </div>
            <div v-if="!snapshot.state?.available">
              <dt>Node.js 版本</dt>
              <dd>{{ diagnostic.nodeVersion }}（要求 {{ diagnostic.nodeRange }}）</dd>
            </div>
            <div v-if="environment?.checkedAt">
              <dt>环境检测时间</dt>
              <dd>{{ new Date(environment.checkedAt).toLocaleString() }}</dd>
            </div>
          </dl>
          <p>
            {{
              diagnostic
                ? '刷新仅获取设备最近上报的结果。如需重新检测，请前往 Runtime。'
                : '暂无诊断信息。请确认设备已连接并在 Runtime 中重新检测。'
            }}
          </p>
        </section>
      </template>
      <el-empty v-else-if="!busy" description="未能加载通知设置" :image-size="64" />
    </div>
    <template #footer>
      <el-button @click="emit('update:modelValue', false)">关闭</el-button>
      <el-button type="primary" :loading="busy" :disabled="!snapshot" @click="save">
        保存设置
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.notification-settings {
  display: grid;
  gap: 20px;
  min-height: 128px;
  color: var(--ui-ink);
}
.notification-settings p {
  margin: 4px 0 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--ui-muted);
}
.notification-summary {
  padding: 16px;
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-card);
  background: var(--ui-nav);
}
.notification-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.notification-icon {
  align-self: flex-start;
  width: 32px;
  height: 32px;
  color: var(--ui-accent);
  background: var(--ui-selected);
  font-size: 18px;
  border-radius: var(--ui-radius-card);
}
.notification-copy {
  flex: 1;
}
.effective-state {
  flex-wrap: wrap;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--ui-line);
  font-size: 13px;
}
.diagnostic-heading {
  flex-wrap: wrap;
}
.diagnostic-list {
  margin: 8px 0;
  font-size: 13px;
}
.diagnostic-list > div {
  display: grid;
  grid-template-columns: minmax(86px, 24%) minmax(0, 1fr);
  gap: 12px;
  padding: 8px 0;
  border-bottom: 1px solid var(--el-border-color-lighter);
}
.diagnostic-list dt {
  color: var(--ui-muted);
}
.diagnostic-list dd {
  margin: 0;
}
.diagnostic-list code {
  font-size: 12px;
}
.permission-allowed {
  color: var(--el-color-success-dark-2);
}
.permission-denied {
  color: var(--el-color-danger-dark-2);
}
@media (max-width: 480px) {
  .notification-icon {
    display: none;
  }
  .notification-summary {
    padding: 12px;
  }
}
</style>
