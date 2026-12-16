<script setup lang="ts">
import { computed, ref } from 'vue'

import { Delete, Plus } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'

import type { SandboxDetection, SandboxSettings } from '@rcm/sandbox'

import type { WorkspaceView } from '../../../types/runtime'

const props = defineProps<{
  /** 当前服务器的本地工作区授权。 */
  workspace: WorkspaceView
  /** 当前平台实测能力，仅用于说明和限制不可选项。 */
  detection: SandboxDetection | null
  /** 正在检测原生后端。 */
  loading: boolean
  /** 正在校验并写入本机授权。 */
  saving: boolean
  /** 本机检测或策略保存错误。 */
  error: string
}>()
const emit = defineEmits<{
  close: []
  save: [policy: NonNullable<WorkspaceView['sandboxPolicy']> | null]
}>()

const settings: SandboxSettings = props.workspace.sandboxPolicy ?? {}
const enabled = ref(props.workspace.sandboxPolicy !== undefined)
const network = ref(settings.allowNetwork ?? true)
const loopback = ref(settings.allowHostLoopback ?? false)
const paths = ref((settings.additionalPaths ?? []).map((item) => ({ ...item })))
const denied = ref([...(settings.protectedPaths ?? [])])
/** 只编辑可公开的开发选项，不展示宿主环境或凭据。 */
const names = ['NODE_ENV', 'TZ', 'LANG', 'LC_ALL', 'LC_CTYPE', 'CI'] as const
const variables = ref(
  names.flatMap((name) => {
    const value = settings.environment?.[name]
    return value === undefined ? [] : [{ name, value }]
  }),
)
const supported = computed(() => props.detection?.capabilities.network)
const unavailable = computed(
  () => !props.detection?.available || !props.detection.capabilities.filesystem.deny,
)
/** 已保存的网络权限若本机无法满足，只能由用户主动关闭，禁止自动降级。 */
const canSave = computed(
  () =>
    !props.loading &&
    (!enabled.value ||
      (!unavailable.value &&
        (!network.value || supported.value?.egress.includes('allow')) &&
        (!loopback.value || supported.value?.hostLoopback.includes('allow')))),
)

/** 只提交用户选择，默认配置使用空对象。 */
function save() {
  if (!enabled.value) return emit('save', null)

  if ([...paths.value.map((item) => item.path), ...denied.value].some((value) => !value.trim()))
    return ElMessage.warning('请填写完整路径或移除空行')
  if (new Set(variables.value.map((item) => item.name)).size !== variables.value.length)
    return ElMessage.warning('不能重复设置同一个环境变量')
  const next: SandboxSettings = {}
  if (!network.value) next.allowNetwork = false
  if (loopback.value) next.allowHostLoopback = true
  if (paths.value.length) next.additionalPaths = paths.value
  if (denied.value.length) next.protectedPaths = denied.value
  if (variables.value.length)
    next.environment = Object.fromEntries(variables.value.map((item) => [item.name, item.value]))
  emit('save', next)
}
</script>

<template>
  <el-dialog
    :model-value="true"
    title="命令沙箱"
    width="min(600px, 95vw)"
    :close-on-click-modal="false"
    :show-close="!saving"
    @close="emit('close')">
    <div class="sandbox-settings">
      <div class="setting">
        <div>
          <strong>启用命令沙箱</strong>
          <p>{{ workspace.name }} · 仅限制通用命令及其子进程，文件和 Git 专用工具沿用各自权限。</p>
        </div>
        <el-switch v-model="enabled" :disabled="saving" aria-label="启用命令沙箱" />
      </div>
      <el-alert v-if="error" :title="error" type="error" :closable="false" />
      <template v-if="enabled">
        <el-alert v-if="loading" title="正在检测本机隔离能力…" type="info" :closable="false" />
        <el-alert
          v-else-if="detection && unavailable"
          :title="
            detection.issues.map((item) => item.message).join('；') ||
            '当前后端不支持保护路径，无法启用自动配置。'
          "
          type="error"
          :closable="false" />
        <div class="summary">
          <strong>自动管理开发环境</strong>
          <p>
            工作区可读写，常用工具和标准共享依赖只读。为每条命令分配独立临时目录，限制访问 Runtime
            数据及常见个人凭据。
          </p>
          <p>保留系统基础权限，无法保证隔离所有外部文件。仅对可信项目启用。</p>
        </div>
        <div class="setting">
          <div>
            <strong>允许访问外部网络</strong>
            <p>
              {{
                supported && !supported.egress.includes('allow')
                  ? '当前后端不支持联网，请关闭此项。'
                  : '允许访问软件源和外部服务，也可能发送工作区数据。'
              }}
            </p>
          </div>
          <el-switch
            v-model="network"
            aria-label="允许访问外部网络"
            :disabled="saving || (!network && !supported?.egress.includes('allow'))" />
        </div>
        <div class="setting">
          <div>
            <strong>允许访问本机服务</strong>
            <p>
              {{
                supported && !supported.hostLoopback.includes('allow')
                  ? '当前后端不支持开放本机服务。'
                  : '用于本机数据库、代理等。开启后也会允许入站连接。'
              }}
            </p>
          </div>
          <el-switch
            v-model="loopback"
            aria-label="允许访问本机服务"
            :disabled="saving || (!loopback && !supported?.hostLoopback.includes('allow'))" />
        </div>
        <el-collapse :inert="saving">
          <el-collapse-item
            :title="'额外授权与保护（' + (paths.length + denied.length) + '）'"
            name="paths">
            <p>填写已存在的真实绝对路径。仅为项目需要的文件或目录授权。</p>
            <div v-for="(item, i) in paths" :key="i" class="entry">
              <el-input
                v-model="item.path"
                placeholder="文件或目录的绝对路径"
                aria-label="额外授权路径" />
              <el-select v-model="item.access" aria-label="权限">
                <el-option value="read" label="允许读取" />
                <el-option value="write" label="允许修改" />
              </el-select>
              <el-button :icon="Delete" aria-label="移除授权" @click="paths.splice(i, 1)" />
            </div>
            <el-button :icon="Plus" @click="paths.push({ path: '', access: 'read' })">
              添加授权
            </el-button>
            <p>禁止命令访问指定路径，例如工作区中的私密配置文件。</p>
            <div v-for="(_, i) in denied" :key="i" class="entry">
              <el-input
                v-model="denied[i]"
                placeholder="禁止访问的绝对路径"
                aria-label="保护路径" />
              <el-button :icon="Delete" aria-label="移除保护" @click="denied.splice(i, 1)" />
            </div>
            <el-button :icon="Plus" @click="denied.push('')">添加保护路径</el-button>
          </el-collapse-item>
          <el-collapse-item :title="'开发环境变量（' + variables.length + '）'" name="variables">
            <p>仅设置当前工作区的非敏感参数，不要填写令牌或密码。</p>
            <div v-for="(item, i) in variables" :key="i" class="entry">
              <el-select v-model="item.name" aria-label="变量名">
                <el-option
                  v-for="name in names"
                  :key="name"
                  :value="name"
                  :disabled="variables.some((v) => v.name === name && v !== item)" />
              </el-select>
              <el-input v-model="item.value" placeholder="变量值" aria-label="变量值" />
              <el-button :icon="Delete" aria-label="移除变量" @click="variables.splice(i, 1)" />
            </div>
            <el-button
              :icon="Plus"
              :disabled="variables.length >= names.length"
              @click="
                variables.push({
                  name: names.find((name) => !variables.some((v) => v.name === name))!,
                  value: '',
                })
              ">
              添加变量
            </el-button>
          </el-collapse-item>
        </el-collapse>
        <details v-if="detection?.available">
          <summary>查看本机隔离能力</summary>
          <p>{{ detection.platform }} · {{ detection.backend }}</p>
          <p v-for="warning in detection.warnings" :key="warning">{{ warning }}</p>
          <p>自动识别的工具及共享依赖可能含有指向外部文件的硬链接，命令可读取其内容。</p>
        </details>
      </template>
      <p v-else>关闭时命令以本机账号运行，可能访问其他项目、个人文件及网络。</p>
    </div>
    <template #footer>
      <el-button :disabled="saving" @click="emit('close')">取消</el-button>
      <el-button type="primary" :loading="saving" :disabled="!canSave" @click="save">
        保存
      </el-button>
    </template>
  </el-dialog>
</template>
<style scoped>
.sandbox-settings {
  display: grid;
  gap: 16px;
  overflow-wrap: anywhere;
}
.setting,
.entry {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.setting .el-switch {
  flex: none;
}
.summary {
  background: var(--el-fill-color-light);
  padding: 12px 16px;
  border-radius: 6px;
}
strong,
summary {
  color: var(--el-text-color-primary);
}
summary {
  cursor: pointer;
}
p {
  font-size: 13px;
  line-height: 1.6;
  color: var(--el-text-color-regular);
  margin: 4px 0;
}
.entry {
  margin: 8px 0;
  gap: 8px;
}
.entry .el-select {
  flex: 0 0 128px;
}
.entry .el-input {
  min-width: 0;
}
</style>
