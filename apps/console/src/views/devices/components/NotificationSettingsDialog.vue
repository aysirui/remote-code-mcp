<script setup lang="ts">
import { computed, ref, watch } from 'vue'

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
const testResult = computed(() => snapshot.value?.state?.test)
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
const testLabel = computed(() =>
  testResult.value
    ? {
        pending: '等待本机确认',
        received: '用户已确认收到',
        notReceived: '用户未收到通知',
        failed: '发送失败',
        expired: '确认已超时',
        invalidated: '环境已变化，请重新测试',
      }[testResult.value.status]
    : '尚未测试或当前版本未提供',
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
    width="480px"
    @update:model-value="emit('update:modelValue', $event)">
    <div v-loading="busy">
      <el-alert
        type="info"
        :closable="false"
        title="仅管理当前服务器绑定的通知"
        description="本机用户必须先在 Runtime 启用系统通知。快捷审批权限只能在本机设置，Console 无法扩大该权限。" />
      <el-form v-if="snapshot" label-position="top">
        <el-form-item label="接收当前服务器的系统通知">
          <el-switch v-model="enabled" />
        </el-form-item>
        <el-form-item label="实际生效状态">
          <el-tag v-if="snapshot.pending" type="warning">等待同步</el-tag>
          <el-tag v-else-if="!snapshot.state" type="info">设备离线或版本不支持</el-tag>
          <el-tag v-else-if="!snapshot.state.available" type="warning">当前环境不可用</el-tag>
          <el-tag v-else-if="!snapshot.state.localEnabled" type="info">本机总开关已关闭</el-tag>
          <el-tag v-else :type="snapshot.state.enabled ? 'success' : 'info'">
            {{ snapshot.state.enabled ? '已开启' : '已关闭' }}
          </el-tag>
        </el-form-item>
        <el-form-item v-if="diagnostic" label="本机诊断信息">
          <el-descriptions :column="1" border size="small" class="notification-diagnostics">
            <el-descriptions-item v-if="diagnostic.componentReady !== undefined" label="通知组件">
              {{ diagnostic.componentReady ? '已就绪' : '未就绪' }}
            </el-descriptions-item>
            <el-descriptions-item label="状态码">{{ diagnostic.code }}</el-descriptions-item>
            <el-descriptions-item label="系统通知权限">
              <el-tag
                :type="
                  environment?.permission === 'allowed'
                    ? 'success'
                    : environment?.permission === 'denied'
                      ? 'danger'
                      : 'info'
                "
                effect="plain">
                {{ permissionLabel }}
              </el-tag>
              <div v-if="permissionHint" class="muted notification-permission-hint">
                {{ permissionHint }}
              </div>
            </el-descriptions-item>
            <el-descriptions-item label="桌面会话">{{ sessionLabel }}</el-descriptions-item>
            <el-descriptions-item v-if="environment?.checkedAt" label="环境检测时间">
              {{ new Date(environment.checkedAt).toLocaleString() }}
            </el-descriptions-item>
            <el-descriptions-item label="通知送达验证">
              <el-tag :type="testResult?.status === 'received' ? 'success' : 'info'" effect="plain">
                {{ testLabel }}
              </el-tag>
            </el-descriptions-item>
            <el-descriptions-item v-if="testResult" label="最近测试时间">
              {{ new Date(testResult.startedAt).toLocaleString() }}
            </el-descriptions-item>
            <el-descriptions-item v-if="!snapshot.state?.available" label="Node.js">
              {{ diagnostic.nodeVersion }}；要求 {{ diagnostic.nodeRange }}
            </el-descriptions-item>
          </el-descriptions>
          <div class="muted notification-diagnostics-hint">
            诊断为本机上报的快照；权限检测及送达确认只能在 Runtime 中操作。
          </div>
          <el-button :disabled="busy" @click="refreshSnapshot">刷新诊断信息</el-button>
        </el-form-item>
      </el-form>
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
.notification-diagnostics {
  width: 100%;
  overflow-wrap: anywhere;
}
.notification-permission-hint {
  margin-top: 4px;
  font-size: 12px;
  line-height: 1.5;
}
.notification-diagnostics-hint {
  width: 100%;
  margin: 8px 0;
}
</style>
