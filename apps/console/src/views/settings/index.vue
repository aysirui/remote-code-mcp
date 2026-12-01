<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router'

import {
  Connection,
  FolderOpened,
  Monitor,
  RefreshRight,
  Search,
  Timer,
} from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'

import { request } from '../../api'
import type { ConsoleContext } from '../../composables/use-console'

/** Server 返回的统一字段定义和当前配置层级。 */
type SettingsView = {
  definitions: Record<string, { default: number; min: number; max: number; label: string }>
  overrides: Record<string, number>
  inherited: Record<string, number>
  effective: Record<string, number>
}
const { workspaces, devices } = inject<ConsoleContext>('console')!
const route = useRoute()
const router = useRouter()
const scope = computed(() =>
  typeof route.query.workspace === 'string' ? route.query.workspace : '',
)
const url = computed(() =>
  scope.value
    ? '/api/me/workspaces/' + encodeURIComponent(scope.value) + '/settings'
    : '/api/me/settings',
)
const model = ref<SettingsView>()
const draft = ref<Record<string, number>>({})
const busy = ref(false)
const error = ref('')
/** 分类固定排序，字段仍由 Server 定义动态生成。 */
const categories = [
  {
    id: 'file',
    label: '文件与传输',
    icon: FolderOpened,
    description: '文件读写、媒体预览、传输凭据及文件操作限制。',
  },
  {
    id: 'search',
    label: '文件搜索',
    icon: Search,
    description: '控制搜索范围、匹配数量和单文件大小。',
  },
  { id: 'command', label: '命令执行', icon: Monitor, description: '调整命令执行时限及输出容量。' },
  {
    id: 'git',
    label: 'Git 操作',
    icon: Connection,
    description: '控制 Git 操作时限、输出容量及暂存文件数量。',
  },
  {
    id: 'approval',
    label: '审批与 RPC',
    icon: Timer,
    description: '调整人工审批和普通 RPC 的等待预算。',
  },
] as const
const activeCategory = ref<string>('file')
const groups = computed(() => {
  const result: Record<string, string[]> = Object.fromEntries(
    categories.map((category) => [category.id, []]),
  )
  for (const key of Object.keys(model.value?.definitions ?? {})) {
    const group = key.startsWith('file')
      ? 'file'
      : key.startsWith('search')
        ? 'search'
        : key.startsWith('git')
          ? 'git'
          : key.startsWith('approval') || key.startsWith('rpc')
            ? 'approval'
            : 'command'
    result[group].push(key)
  }
  return result
})
const currentCategory = computed(
  () => categories.find((category) => category.id === activeCategory.value) ?? categories[0],
)
const activeKeys = computed(() => groups.value[currentCategory.value.id])
const dirtyKeys = computed(() =>
  Object.keys(model.value?.definitions ?? {}).filter(
    (key) => draft.value[key] !== model.value?.overrides[key],
  ),
)
const overriddenCount = computed(() => Object.keys(draft.value).length)
const inheritedLabel = computed(() => (scope.value ? '继承用户默认' : '系统默认'))
const categoryOptions = computed(() =>
  categories.map((category) => ({ label: category.label, value: category.id })),
)

/** 切换分类保留草稿；离开页面或切换配置对象时才确认未保存修改。 */
async function confirmDiscard() {
  if (!dirtyKeys.value.length) return true
  try {
    await ElMessageBox.confirm('当前配置存在未保存的修改，是否放弃这些修改？', '未保存的配置', {
      type: 'warning',
      confirmButtonText: '放弃修改',
      cancelButtonText: '继续编辑',
    })
    return true
  } catch {
    return false
  }
}
onBeforeRouteLeave(() => (busy.value ? false : confirmDiscard()))
onBeforeRouteUpdate((to, from) =>
  to.query.workspace === from.query.workspace ? true : busy.value ? false : confirmDiscard(),
)

/** 配置使用字节、毫秒持久化，界面以易读的单位展示。 */
function unit(key: string) {
  if (key.endsWith('Ms')) return { factor: 1000, label: '秒' }
  if (key.endsWith('Bytes')) {
    if ((model.value?.definitions[key]?.min ?? 0) >= 1024 * 1024)
      return { factor: 1024 * 1024, label: 'MiB' }
    return { factor: 1024, label: 'KiB' }
  }
  return { factor: 1, label: '项' }
}
function update(key: string, value: number | undefined) {
  if (value !== undefined) draft.value[key] = Math.round(value * unit(key).factor)
}
function inherit(key: string) {
  delete draft.value[key]
}
/** 重新加载前确认是否丢弃草稿。 */
async function reload() {
  if (await confirmDiscard()) await load()
}
async function load() {
  const target = url.value
  model.value = undefined
  error.value = ''
  busy.value = true
  try {
    const data = await request<SettingsView>(target)
    if (url.value !== target) return
    model.value = data
    draft.value = { ...data.overrides }
  } catch (e) {
    if (url.value === target) error.value = e instanceof Error ? e.message : '配置加载失败'
  } finally {
    if (url.value === target) busy.value = false
  }
}
async function save() {
  const target = url.value
  busy.value = true
  try {
    const data = await request<SettingsView>(target, 'PATCH', draft.value)
    if (url.value === target) {
      model.value = data
      draft.value = { ...data.overrides }
      ElMessage.success('运行配置已保存')
    }
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : '配置保存失败')
  } finally {
    if (url.value === target) busy.value = false
  }
}
watch(url, load, { immediate: true })
</script>

<template>
  <div v-loading="busy" class="card settings-panel">
    <header class="settings-header">
      <div class="scope-control">
        <label class="field-caption" for="settings-scope">配置对象</label>
        <el-select
          id="settings-scope"
          :model-value="scope"
          :disabled="busy"
          @change="
            (value: string) =>
              router.replace({ name: 'settings', query: value ? { workspace: value } : {} })
          ">
          <el-option label="用户默认配置" value="" />
          <el-option
            v-for="workspace in workspaces"
            :key="workspace.id"
            :value="workspace.id"
            :label="
              workspace.name +
              ' · ' +
              (devices.find((d) => d.id === workspace.deviceId)?.name || '未知设备')
            " />
        </el-select>
        <p class="scope-hint">
          {{
            scope ? '仅影响此工作区，未覆盖项继承用户默认配置。' : '适用于所有未单独覆盖的工作区。'
          }}
        </p>
      </div>
      <el-button :icon="RefreshRight" :disabled="busy" @click="reload">重新加载</el-button>
    </header>
    <el-alert v-if="error" :title="error" type="error" :closable="false" />
    <template v-if="model">
      <div class="category-bar">
        <el-segmented
          v-model="activeCategory"
          :options="categoryOptions"
          class="category-switch"
          size="large">
          <template #default="{ item }">
            <span class="category-option">
              {{ item.label }}
              <span
                v-if="groups[item.value].some((key) => dirtyKeys.includes(key))"
                class="change-dot"
                aria-label="有未保存修改" />
            </span>
          </template>
        </el-segmented>
      </div>
      <section class="category-content" :aria-label="currentCategory.label">
        <div class="category-heading">
          <div class="category-icon">
            <el-icon><component :is="currentCategory.icon" /></el-icon>
          </div>
          <div class="category-title">
            <h3>{{ currentCategory.label }}</h3>
            <p>{{ currentCategory.description }}</p>
          </div>
          <span class="category-count">{{ activeKeys.length }} 项配置</span>
        </div>
        <div class="settings-grid">
          <div
            v-for="key in activeKeys"
            :key="key"
            class="setting-item"
            :class="{ 'is-overridden': draft[key] !== undefined }">
            <div class="setting-heading">
              <label :for="'setting-' + key">{{ model.definitions[key].label }}</label>
              <span v-if="dirtyKeys.includes(key)" class="status-label pending">未保存</span>
              <span v-else-if="draft[key] !== undefined" class="status-label overridden">
                已覆盖
              </span>
              <span v-else class="status-label">{{ inheritedLabel }}</span>
            </div>
            <div class="setting-value">
              <el-input-number
                :id="'setting-' + key"
                :model-value="(draft[key] ?? model.inherited[key]) / unit(key).factor"
                :min="model.definitions[key].min / unit(key).factor"
                :max="model.definitions[key].max / unit(key).factor"
                controls-position="right"
                :disabled="busy"
                @change="(value: number | undefined) => update(key, value)" />
              <span class="setting-unit">{{ unit(key).label }}</span>
              <el-button
                v-if="draft[key] !== undefined"
                text
                type="primary"
                size="small"
                :disabled="busy"
                @click="inherit(key)">
                恢复继承
              </el-button>
            </div>
            <div class="setting-meta">
              <span>
                范围 {{ model.definitions[key].min / unit(key).factor }} –
                {{ model.definitions[key].max / unit(key).factor }}
              </span>
              <span>
                继承值 {{ model.inherited[key] / unit(key).factor }} {{ unit(key).label }}
              </span>
            </div>
          </div>
        </div>
      </section>
      <footer class="settings-footer">
        <div class="footer-info">
          <span>{{ overriddenCount }} / {{ Object.keys(model.definitions).length }} 项已覆盖</span>
          <span v-if="dirtyKeys.length" class="unsaved-text">{{ dirtyKeys.length }} 项待保存</span>
          <span v-else>配置已同步</span>
        </div>
        <div class="footer-actions">
          <el-button :disabled="busy || !overriddenCount" @click="draft = {}">
            全部恢复继承
          </el-button>
          <el-button
            v-if="dirtyKeys.length"
            :disabled="busy"
            @click="draft = { ...model.overrides }">
            取消修改
          </el-button>
          <el-button type="primary" :disabled="!dirtyKeys.length" :loading="busy" @click="save">
            保存配置
          </el-button>
        </div>
      </footer>
    </template>
  </div>
  <p class="settings-note">配置保存后对后续工具调用生效，不改变 Runtime 本地授权及强制审批规则。</p>
</template>

<style scoped>
.settings-panel {
  padding: 0;
  overflow: hidden;
}
.settings-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
  padding: 24px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}
.scope-control {
  min-width: 0;
  width: min(100%, 420px);
}
.field-caption {
  display: block;
  font-weight: 600;
  margin-bottom: 8px;
  color: var(--ui-ink);
}
.scope-control .el-select {
  width: 100%;
}
.scope-hint,
.settings-note {
  margin: 8px 0 0;
  color: var(--ui-muted);
  font-size: 12px;
  line-height: 1.6;
}
.settings-panel > .el-alert {
  margin: 16px 24px;
  width: auto;
}
.category-bar {
  padding: 20px 24px 0;
  overflow-x: auto;
}
.category-switch {
  min-width: max-content;
  --el-border-radius-base: 8px;
}
.category-option {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 3px 10px;
  white-space: nowrap;
}
.change-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--el-color-warning);
}
.category-content {
  padding: 24px;
}
.category-heading {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 20px;
}
.category-icon {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  flex-shrink: 0;
  border-radius: var(--ui-radius-card);
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  font-size: 20px;
}
.category-title {
  flex: 1;
  min-width: 0;
}
.category-title h3 {
  margin: 0 0 4px;
  font-size: 16px;
  color: var(--ui-ink);
}
.category-title p {
  margin: 0;
  color: var(--ui-muted);
  font-size: 13px;
  line-height: 1.5;
}
.category-count {
  white-space: nowrap;
  color: var(--ui-muted);
  font-size: 12px;
}
.settings-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 290px), 1fr));
  gap: 12px;
}
.setting-item {
  min-width: 0;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: var(--ui-radius-card);
  padding: 16px;
  background: var(--el-bg-color);
}
.setting-item.is-overridden {
  border-color: var(--el-color-primary-light-7);
}
.setting-heading {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 8px;
  margin-bottom: 14px;
}
.setting-heading label {
  font-weight: 600;
  color: var(--ui-ink);
  font-size: 14px;
  line-height: 20px;
}
.status-label {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--ui-muted);
  line-height: 20px;
}
.status-label.overridden {
  color: var(--el-color-primary);
}
.status-label.pending,
.unsaved-text {
  color: var(--el-color-warning);
}
.setting-value {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 34px;
}
.setting-value .el-input-number {
  width: 130px;
  max-width: 60%;
}
.setting-value .el-button {
  margin-left: auto;
  padding: 4px;
}
.setting-unit {
  color: var(--ui-muted);
  font-size: 12px;
}
.setting-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  color: var(--ui-muted);
  font-size: 12px;
  margin-top: 12px;
  line-height: 1.5;
}
.settings-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 16px 24px;
  border-top: 1px solid var(--el-border-color-lighter);
  background: var(--el-fill-color-lighter);
}
.footer-info {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--ui-muted);
}
.footer-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.footer-actions .el-button {
  margin: 0;
}
.settings-note {
  padding: 0 4px;
}
@media (max-width: 650px) {
  .settings-header {
    flex-wrap: wrap;
    padding: 16px;
    gap: 12px;
  }
  .scope-control {
    width: 100%;
  }
  .category-bar {
    padding: 16px 16px 0;
  }
  .category-content {
    padding: 16px;
  }
  .category-count {
    display: none;
  }
  .settings-grid {
    grid-template-columns: 1fr;
  }
  .settings-footer {
    padding: 16px;
  }
  .footer-actions {
    width: 100%;
  }
}
</style>
