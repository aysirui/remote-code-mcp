<script setup lang="ts">
import { ref, watch } from 'vue'

import { ElMessage } from 'element-plus'

import type { DeviceNotificationState } from '@rcm/protocol'

import { request } from '../../../api'

const props = defineProps<{ modelValue: boolean; deviceId?: string }>()
const emit = defineEmits<{ 'update:modelValue': [boolean]; saved: [] }>()
type Snapshot = { desired: boolean; state?: DeviceNotificationState; pending: boolean }
const snapshot = ref<Snapshot>()
const enabled = ref(true)
const busy = ref(false)
let revision = 0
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
        <el-form-item
          v-if="snapshot.state?.diagnostic && !snapshot.state.available"
          label="诊断信息">
          <div>{{ snapshot.state.diagnostic.code }}</div>
          <div>
            Node.js {{ snapshot.state.diagnostic.nodeVersion }}；要求
            {{ snapshot.state.diagnostic.nodeRange }}
          </div>
          <div>请在本机 Runtime 的通知设置中重新检测。</div>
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
