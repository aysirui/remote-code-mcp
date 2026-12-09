<script setup lang="ts">
import { inject, ref } from 'vue'

import { Monitor, Plus } from '@element-plus/icons-vue'

import ListFooter from '../../components/data-list/ListFooter.vue'
import type { ConsoleContext } from '../../composables/use-console'
import { useLocalPage } from '../../composables/use-local-page'

import NotificationSettingsDialog from './components/NotificationSettingsDialog.vue'

const selectedDevice = ref<string>()
const showNotificationSettings = ref(false)
function notificationSettings(id: string) {
  selectedDevice.value = id
  showNotificationSettings.value = true
}

const { devices, rename, revoke, navigate } = inject<ConsoleContext>('console')!
const { rows, page, pageSize, total, resize } = useLocalPage(devices)
</script>
<template>
  <div class="card">
    <div class="row-between">
      <h3 class="card-title">我的设备</h3>
      <el-button type="primary" @click="navigate('activate')">
        <el-icon><Plus /></el-icon>
        绑定设备
      </el-button>
    </div>
    <div v-for="d in rows" :key="d.id" class="device-row">
      <div class="device-icon">
        <el-icon><Monitor /></el-icon>
      </div>
      <div>
        <strong>{{ d.name }}</strong>
        <div class="muted">
          {{ d.platform }} · {{ d.runtimeVersion || '未知版本' }} ·
          {{
            d.lastSeenAt ? '最近连接 ' + new Date(d.lastSeenAt).toLocaleString() : '暂无连接记录'
          }}
        </div>
      </div>
      <div class="spacer"></div>
      <el-tag :type="d.online ? 'success' : 'info'">{{ d.online ? '在线' : '离线' }}</el-tag>
      <el-button v-if="/win|darwin|mac/i.test(d.platform)" text @click="notificationSettings(d.id)">
        通知设置
      </el-button>
      <el-button text @click="rename(d)">重命名</el-button>
      <el-button text type="danger" @click="revoke(d)">解绑</el-button>
    </div>
    <NotificationSettingsDialog v-model="showNotificationSettings" :device-id="selectedDevice" />
    <el-empty v-if="!devices.length" description="还没有绑定设备" />
    <ListFooter
      v-if="total > 10"
      :page="page"
      :page-size="pageSize"
      :total="total"
      :busy="false"
      @page="page = $event"
      @size="resize" />
  </div>
</template>
