<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'

import { Delete, FolderOpened, InfoFilled, Plus } from '@element-plus/icons-vue'

import type {
  FilesystemRule,
  NetworkAction,
  NetworkPolicy,
  SandboxPolicy,
  SharedPathCandidate,
  ToolPathCandidate,
} from '@rcm/sandbox'

import type { WorkspaceView } from '../../../types/runtime'

const props = defineProps<{
  workspace: WorkspaceView
  policy: SandboxPolicy | null
  loading: boolean
  saving: boolean
  error: string
  resources: {
    sharedPaths: SharedPathCandidate[]
    toolPaths: ToolPathCandidate[]
    defaultSharedPaths: string[]
  } | null
  discovering: boolean
}>()

const emit = defineEmits<{
  close: []
  reset: []
  discover: []
  save: [policy: SandboxPolicy | null]
}>()

const enabled = ref(Boolean(props.workspace.sandboxPolicy))
const tab = ref('filesystem')
const baseline = ref<'strict' | 'native'>('strict')
const rules = ref<FilesystemRule[]>([])
const network = ref<Required<NetworkPolicy>>({
  egress: 'deny',
  ingress: 'deny',
  hostLoopback: 'deny',
  hostDns: 'deny',
})
const inherit = ref<'minimal' | 'none'>('minimal')
const managedNames = new Set(['HOME', 'TMPDIR', 'TMP', 'TEMP', 'USERPROFILE', 'LOCALAPPDATA'])
const include = ref<string[]>([])
const exclude = ref<string[]>([])
const variables = ref<Array<{ name: string; value: string }>>([])
const busy = computed(() => props.loading || props.saving || props.discovering)
const selectedShared = ref<string[]>([])
const selectedTools = ref<string[]>([])
const showResources = ref(false)
watch(
  () => props.resources,
  () => {
    selectedShared.value = []
    selectedTools.value = []
  },
)
const errorNotice = ref<HTMLElement | null>(null)

// 错误出现在表单前方；长表单保存失败时自动将完整错误带回可视区域。
watch(
  () => props.error,
  async (error) => {
    if (!error) return
    await nextTick()
    errorNotice.value?.scrollIntoView({ block: 'nearest' })
  },
)

watch(
  () => props.policy,
  (policy) => {
    if (!policy) return
    baseline.value = policy.filesystem.baseline ?? 'strict'
    rules.value = policy.filesystem.rules.map((rule) => ({ ...rule }))
    network.value = {
      egress: policy.network?.egress ?? 'deny',
      ingress: policy.network?.ingress ?? 'deny',
      hostLoopback: policy.network?.hostLoopback ?? 'deny',
      hostDns: policy.network?.hostDns ?? 'deny',
    }
    inherit.value = policy.environment?.inherit ?? 'minimal'
    include.value = [...(policy.environment?.include ?? [])]
    exclude.value = [...(policy.environment?.exclude ?? [])]
    variables.value = Object.entries(policy.environment?.set ?? {}).map(([name, value]) => ({
      name,
      value,
    }))
  },
  { immediate: true },
)

const networkOptions: Array<{ key: keyof NetworkPolicy; label: string; description: string }> = [
  {
    key: 'egress',
    label: '访问外部网络',
    description: '允许命令访问远程 Git 仓库、软件包仓库和其他网络服务，同时允许 DNS 域名解析。',
  },
  {
    key: 'ingress',
    label: '接受网络连接',
    description: '允许外部设备连接命令启动的网络服务，具体范围取决于操作系统。',
  },
  {
    key: 'hostLoopback',
    label: '访问本机服务',
    description:
      '允许访问宿主机的本地服务，例如 localhost 上的开发服务器。需先开启「接受网络连接」。',
  },
]

const hasManagedDirectoryConflict = computed(() =>
  [...variables.value.map((item) => item.name), ...include.value, ...exclude.value].some((name) =>
    managedNames.has(name.toUpperCase()),
  ),
)

function removeManagedDirectoryConflicts() {
  variables.value = variables.value.filter((item) => !managedNames.has(item.name.toUpperCase()))
  include.value = include.value.filter((name) => !managedNames.has(name.toUpperCase()))
  exclude.value = exclude.value.filter((name) => !managedNames.has(name.toUpperCase()))
}

const validationError = computed(() => {
  if (!enabled.value || !props.policy) return ''
  if (baseline.value === 'strict' && rules.value.some((rule) => rule.shared))
    return '严格限制访问不允许共享资源，请将共享规则改为普通只读或移除。'
  if (rules.value.some((rule) => !rule.path.trim()))
    return '请填写所有文件权限规则的绝对路径，或移除空白规则。'
  const paths = rules.value.map((rule) => rule.path.trim())
  if (new Set(paths).size !== paths.length) return '同一个路径只能配置一条文件权限规则。'
  if (network.value.hostLoopback === 'allow' && network.value.ingress !== 'allow')
    return '允许访问本机服务时，必须同时允许接受网络连接。'
  if (network.value.egress !== network.value.hostDns)
    return '访问外部网络与 DNS 查询需同时开启或关闭。'
  if (variables.value.some((item) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(item.name)))
    return '请填写有效的环境变量名称，或移除空白变量。'
  const names = variables.value.map((item) => item.name)
  if (new Set(names).size !== names.length) return '环境变量名称不能重复。'
  if (hasManagedDirectoryConflict.value)
    return '运行目录由 Sandbox 统一管理，请移除冲突的 HOME、TEMP、TMP、TMPDIR、USERPROFILE、LOCALAPPDATA 配置。'
  if (names.some((name) => exclude.value.includes(name)))
    return '同一个环境变量不能同时设置和排除。'
  return ''
})

function setRuleAccess(rule: FilesystemRule, value: FilesystemRule['access'] | 'shared') {
  rule.access = value === 'shared' ? 'read' : value
  if (value === 'shared') rule.shared = true
  else delete rule.shared
}

function normalizePath(input: string) {
  const normalized = input.trim().replaceAll('\\', '/').replace(/\/+$/, '')
  return /^[A-Za-z]:\//.test(normalized) ? normalized.toLowerCase() : normalized
}

function toolCovered(value: string) {
  const target = normalizePath(value)
  return rules.value.some((rule) => {
    const parent = normalizePath(rule.path)
    return parent && (target === parent || target.startsWith(parent + '/'))
  })
}

function toolConflict(value: string) {
  const target = normalizePath(value)
  return rules.value.some(
    (rule) => rule.access === 'write' && normalizePath(rule.path).startsWith(target + '/'),
  )
}

function existingToolRule(value: string) {
  return rules.value.find((rule) => normalizePath(rule.path) === normalizePath(value))
}

function canUpgradeTool(value: string) {
  const rule = existingToolRule(value)
  return baseline.value === 'native' && rule?.access === 'read' && !rule.shared
}

const missingCommonTools = computed(() =>
  (props.resources?.toolPaths ?? []).filter(
    (item) =>
      item.default &&
      (canUpgradeTool(item.path) || (!toolCovered(item.path) && !toolConflict(item.path))),
  ),
)

function addToolRule(value: string, common: boolean) {
  const shared = common && baseline.value === 'native'
  const existing = existingToolRule(value)
  if (existing) {
    // 仅在用户明确补充常用工具时转换同路径的普通只读规则。
    if (shared && canUpgradeTool(value)) existing.shared = true
    return
  }
  if (toolCovered(value) || toolConflict(value)) return
  rules.value.push({ path: value, access: 'read', ...(shared ? { shared: true as const } : {}) })
}

function canAddDefaultShared(value: string) {
  if (baseline.value !== 'native') return false
  const target = normalizePath(value)
  // 仅收紧工作区默认写权限；保留其他已有规则及明确拒绝的路径。
  const workspaceRoot = normalizePath(props.workspace.root)
  return !rules.value.some((rule) => {
    const current = normalizePath(rule.path)
    if (current === workspaceRoot && rule.access === 'write') return false
    return (
      current === target || current.startsWith(target + '/') || target.startsWith(current + '/')
    )
  })
}

const missingDefaultShared = computed(() =>
  (props.resources?.defaultSharedPaths ?? []).filter(canAddDefaultShared),
)

function addCommonTools() {
  for (const item of missingCommonTools.value) addToolRule(item.path, true)
  for (const value of missingDefaultShared.value)
    rules.value.push({ path: value, access: 'read', shared: true })
  selectedTools.value = selectedTools.value.filter((value) => !toolCovered(value))
  selectedShared.value = selectedShared.value.filter((value) => !existingToolRule(value))
}

function addDiscoveredRules() {
  for (const value of selectedTools.value) {
    const common = props.resources?.toolPaths.some((item) => item.path === value && item.default)
    addToolRule(value, Boolean(common))
  }
  if (baseline.value === 'native') {
    for (const value of selectedShared.value) {
      if (existingToolRule(value)) continue
      rules.value.push({ path: value, access: 'read', shared: true })
    }
  }
  selectedShared.value = []
  selectedTools.value = []
  showResources.value = false
}

function discoverResources() {
  showResources.value = true
  emit('discover')
}

function addRule() {
  rules.value.push({ path: '', access: 'read' })
}

function changeNetwork(key: keyof NetworkPolicy, value: NetworkAction) {
  network.value[key] = value
  if (key === 'egress') network.value.hostDns = value
  if (key === 'ingress' && value === 'deny') network.value.hostLoopback = 'deny'
}

function save() {
  if (busy.value) return
  if (!enabled.value) {
    emit('save', null)
    return
  }
  if (!props.policy || validationError.value) return
  emit('save', {
    ...props.policy,
    filesystem: {
      ...props.policy.filesystem,
      baseline: baseline.value,
      rules: rules.value.map((rule) => ({ ...rule })),
    },
    network: { ...network.value },
    environment: {
      ...props.policy.environment,
      inherit: inherit.value,
      managedDirectories: true,
      include: [...include.value],
      exclude: [...exclude.value],
      set: Object.fromEntries(variables.value.map(({ name, value }) => [name, value])),
    },
  })
}
</script>

<template>
  <el-dialog
    :model-value="true"
    title="命令沙箱设置"
    width="min(760px, 95vw)"
    class="sandbox-settings-dialog"
    :close-on-click-modal="false"
    :close-on-press-escape="!saving"
    :show-close="!saving"
    @close="emit('close')">
    <div class="sandbox-body">
      <div class="sandbox-overview">
        <div class="sandbox-workspace">
          <el-icon class="sandbox-workspace-icon"><FolderOpened /></el-icon>
          <div class="sandbox-workspace-details">
            <div class="sandbox-workspace-name">{{ workspace.name }}</div>
            <div class="sandbox-hint sandbox-path" :title="workspace.root">
              {{ workspace.root }}
            </div>
          </div>
        </div>
        <div class="sandbox-toggle">
          <div>
            <strong>启用命令沙箱</strong>
            <div class="sandbox-hint">限制命令及其子进程的文件和网络访问。</div>
          </div>
          <el-switch v-model="enabled" :disabled="saving" aria-label="启用命令沙箱" />
        </div>
      </div>

      <div v-if="error" ref="errorNotice" class="sandbox-feedback" role="alert">
        <el-alert
          type="error"
          :closable="false"
          show-icon
          title="沙箱配置操作失败"
          :description="error" />
      </div>
      <el-alert
        v-if="validationError"
        type="warning"
        :closable="false"
        show-icon
        :title="validationError" />
      <el-alert
        v-if="!enabled"
        type="warning"
        :closable="false"
        show-icon
        title="沙箱未启用"
        description="命令以本机账号运行，可能访问工作区之外的资源。原有审批规则仍然生效。" />

      <template v-else>
        <div class="sandbox-notice">
          <el-icon><InfoFilled /></el-icon>
          <span>保存及执行时检查隔离能力。沙箱不可用时拒绝执行，原有审批规则仍然生效。</span>
        </div>
        <div
          v-loading="loading"
          class="sandbox-config"
          :class="{ 'sandbox-config-loading': loading }">
          <template v-if="policy">
            <el-tabs v-model="tab">
              <el-tab-pane label="文件权限" name="filesystem">
                <el-form label-position="top" :disabled="busy" @submit.prevent>
                  <el-form-item label="系统基础权限">
                    <el-radio-group v-model="baseline">
                      <el-radio value="native">保留系统基础权限（默认）</el-radio>
                      <el-radio value="strict">严格限制访问</el-radio>
                    </el-radio-group>
                    <div class="sandbox-hint">
                      {{
                        baseline === 'native'
                          ? '保留系统已有权限，兼容常用工具。可能访问列表以外的系统授权文件。'
                          : '仅允许已授权路径及必要系统资源；部分系统不支持。'
                      }}
                    </div>
                  </el-form-item>
                  <div class="sandbox-section-heading">
                    <div>
                      <strong>文件访问规则</strong>
                      <div class="sandbox-hint">
                        常用开发工具及标准共享依赖默认共享只读，其他资源可按需添加。
                      </div>
                    </div>
                    <div class="sandbox-resource-actions">
                      <el-button :disabled="busy" :loading="discovering" @click="discoverResources">
                        发现资源
                      </el-button>
                      <el-button :icon="Plus" :disabled="busy" @click="addRule">添加路径</el-button>
                    </div>
                  </div>
                  <div v-if="showResources" v-loading="discovering" class="sandbox-discovered">
                    <div class="sandbox-hint">
                      根据本机工具搜索路径及实际硬链接生成候选，不代表资源可信。请选择需要的资源；确认加入后还需保存才生效。
                    </div>
                    <template v-if="resources">
                      <el-form-item label="开发工具（只读）">
                        <el-select
                          v-model="selectedTools"
                          multiple
                          filterable
                          collapse-tags
                          collapse-tags-tooltip
                          placeholder="按工具名称或路径搜索"
                          popper-class="sandbox-tool-popper"
                          class="sandbox-full-width">
                          <el-option
                            v-for="item in resources.toolPaths"
                            :key="item.path"
                            :label="item.names.join(' / ') + ' — ' + item.path"
                            :value="item.path"
                            :disabled="toolCovered(item.path) || toolConflict(item.path)">
                            <div class="sandbox-tool-option">
                              <span>{{ item.names.join(' / ') }}</span>
                              <el-tag v-if="toolCovered(item.path)" size="small" type="info">
                                已有规则
                              </el-tag>
                              <el-tag
                                v-else-if="toolConflict(item.path)"
                                size="small"
                                type="warning">
                                权限冲突
                              </el-tag>
                              <el-tag v-else-if="item.default" size="small" type="success">
                                常用工具
                              </el-tag>
                              <div class="sandbox-hint sandbox-path">{{ item.path }}</div>
                            </div>
                          </el-option>
                        </el-select>
                      </el-form-item>
                      <el-form-item label="共享文件或目录（共享只读）">
                        <el-select
                          v-model="selectedShared"
                          multiple
                          filterable
                          collapse-tags
                          collapse-tags-tooltip
                          :disabled="baseline === 'strict'"
                          placeholder="请选择已确认可信的共享资源"
                          class="sandbox-full-width">
                          <el-option
                            v-for="item in resources.sharedPaths"
                            :key="item.path"
                            :label="item.path + '（' + item.files + ' 个外部链接文件）'"
                            :value="item.path"
                            :disabled="rules.some((rule) => rule.path === item.path)" />
                        </el-select>
                      </el-form-item>
                      <div class="sandbox-hint">
                        常用工具默认共享只读，以兼容安装器创建的硬链接。「补充默认资源」可添加缺失的常用工具及标准共享依赖，并将同路径的普通只读工具改为共享只读。已设置的特殊权限保持不变，其他共享资源仍需按需授权。
                      </div>
                    </template>
                    <div class="sandbox-resource-actions">
                      <el-button
                        v-if="missingCommonTools.length || missingDefaultShared.length"
                        :disabled="busy"
                        @click="addCommonTools">
                        补充默认资源（{{
                          missingCommonTools.length + missingDefaultShared.length
                        }}）
                      </el-button>
                      <el-button :disabled="discovering" @click="showResources = false">
                        收起
                      </el-button>
                      <el-button
                        type="primary"
                        :disabled="busy || (!selectedTools.length && !selectedShared.length)"
                        @click="addDiscoveredRules">
                        加入规则
                      </el-button>
                    </div>
                  </div>
                  <div class="sandbox-rule-table">
                    <div class="sandbox-rule-row sandbox-table-heading">
                      <span>文件或目录路径</span>
                      <span>权限</span>
                      <span>操作</span>
                    </div>
                    <div v-for="(rule, index) in rules" :key="index" class="sandbox-rule-row">
                      <el-input
                        v-model="rule.path"
                        placeholder="请输入绝对路径"
                        :aria-label="'路径 ' + (index + 1)"
                        :title="rule.path" />
                      <el-select
                        :model-value="rule.shared ? 'shared' : rule.access"
                        :aria-label="'路径权限 ' + (index + 1)"
                        @change="
                          (value: FilesystemRule['access'] | 'shared') => setRuleAccess(rule, value)
                        ">
                        <el-option
                          value="shared"
                          label="共享只读"
                          :disabled="baseline === 'strict'" />
                        <el-option value="write" label="可读写" />
                        <el-option value="read" label="只读" />
                        <el-option value="deny" label="禁止访问" />
                      </el-select>
                      <el-button
                        :icon="Delete"
                        text
                        type="danger"
                        :aria-label="'移除路径 ' + (index + 1)"
                        @click="rules.splice(index, 1)" />
                    </div>
                    <el-empty
                      v-if="!rules.length"
                      :image-size="48"
                      description="暂无文件访问规则" />
                  </div>
                  <div class="sandbox-hint">
                    子路径不能扩大父路径的权限。共享只读适用于已确认可信的共享文件或目录，允许读取其外部硬链接内容，但禁止修改。Runtime
                    本地数据由后端保护。
                  </div>
                </el-form>
              </el-tab-pane>
              <el-tab-pane label="网络权限" name="network">
                <div v-for="item in networkOptions" :key="item.key" class="sandbox-option">
                  <div>
                    <strong>{{ item.label }}</strong>
                    <div class="sandbox-hint">{{ item.description }}</div>
                  </div>
                  <el-switch
                    :model-value="network[item.key] === 'allow'"
                    :disabled="busy || (item.key === 'hostLoopback' && network.ingress !== 'allow')"
                    :aria-label="item.label"
                    @change="
                      (value: boolean | string | number) =>
                        changeNetwork(item.key, value === true ? 'allow' : 'deny')
                    " />
                </div>
                <div class="sandbox-hint">
                  关闭外部网络会同时关闭 DNS
                  查询；关闭接受网络连接会同时禁止访问本机服务。具体支持情况以本机校验结果为准。
                </div>
              </el-tab-pane>
              <el-tab-pane label="高级设置" name="environment">
                <el-form label-position="top" :disabled="busy" @submit.prevent>
                  <el-form-item label="运行目录">
                    <div class="sandbox-hint">
                      由 Sandbox
                      统一管理，每次执行使用独立的系统临时目录，命令结束后自动清理，清理失败定期重试。Linux
                      使用原生私有临时目录，不在工作区存放沙箱配置或临时文件。
                    </div>
                    <el-button
                      v-if="hasManagedDirectoryConflict"
                      text
                      type="primary"
                      @click="removeManagedDirectoryConflicts">
                      移除冲突的目录变量
                    </el-button>
                  </el-form-item>
                  <el-form-item label="继承环境变量">
                    <el-radio-group v-model="inherit">
                      <el-radio value="minimal">仅继承必要变量（默认）</el-radio>
                      <el-radio value="none">不自动继承</el-radio>
                    </el-radio-group>
                    <div class="sandbox-hint">默认不会主动继承设备凭据、代理认证等敏感变量。</div>
                  </el-form-item>
                  <el-form-item label="额外继承的变量名称">
                    <el-select
                      v-model="include"
                      multiple
                      filterable
                      allow-create
                      default-first-option
                      :reserve-keyword="false"
                      placeholder="输入变量名后按回车添加"
                      class="sandbox-full-width" />
                  </el-form-item>
                  <el-form-item label="排除的变量名称">
                    <el-select
                      v-model="exclude"
                      multiple
                      filterable
                      allow-create
                      default-first-option
                      :reserve-keyword="false"
                      placeholder="输入变量名后按回车添加"
                      class="sandbox-full-width" />
                  </el-form-item>
                  <div class="sandbox-section-heading">
                    <div>
                      <strong>自定义变量</strong>
                      <div class="sandbox-hint">为命令显式设置变量值，名称须通过安全校验。</div>
                    </div>
                    <el-button
                      :icon="Plus"
                      :disabled="busy"
                      @click="variables.push({ name: '', value: '' })">
                      添加变量
                    </el-button>
                  </div>
                  <div class="sandbox-rule-table">
                    <div
                      v-for="(item, index) in variables"
                      :key="index"
                      class="sandbox-rule-row sandbox-env-row">
                      <el-input
                        v-model="item.name"
                        placeholder="变量名称"
                        :aria-label="'变量名称 ' + (index + 1)" />
                      <el-input
                        v-model="item.value"
                        placeholder="变量值"
                        :aria-label="'变量值 ' + (index + 1)" />
                      <el-button
                        :icon="Delete"
                        text
                        type="danger"
                        :aria-label="'移除变量 ' + (index + 1)"
                        @click="variables.splice(index, 1)" />
                    </div>
                    <el-empty
                      v-if="!variables.length"
                      :image-size="48"
                      description="暂无自定义变量" />
                  </div>
                </el-form>
              </el-tab-pane>
            </el-tabs>
          </template>
          <el-empty v-else-if="!loading" :image-size="64" description="尚未加载沙箱配置">
            <el-button @click="emit('reset')">重新加载</el-button>
          </el-empty>
        </div>
      </template>
    </div>
    <template #footer>
      <div class="sandbox-footer">
        <el-button v-if="enabled && policy" text :disabled="busy" @click="emit('reset')">
          恢复默认配置
        </el-button>
        <div class="sandbox-footer-actions">
          <el-button :disabled="saving" @click="emit('close')">取消</el-button>
          <el-button
            type="primary"
            :loading="saving"
            :disabled="loading || (enabled && (!policy || !!validationError))"
            @click="save">
            {{ enabled ? '校验并保存' : '保存' }}
          </el-button>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
/* 共享弹窗规范已负责 header/footer 固定和 body 滚动。
 * 内容采用正常文档流，避免 flex 项收缩及嵌套滚动导致 Alert 被截断。 */
.sandbox-body {
  display: grid;
  gap: 12px;
  min-width: 0;
  align-content: start;
}
.sandbox-body :deep(.el-alert) {
  align-items: flex-start;
  min-width: 0;
}
.sandbox-body :deep(.el-alert__content) {
  min-width: 0;
  overflow-wrap: anywhere;
}
.sandbox-body :deep(.el-alert__description) {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.6;
}
.sandbox-overview {
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-card);
}
.sandbox-workspace,
.sandbox-toggle {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
}
.sandbox-workspace {
  background: var(--ui-nav);
  border-bottom: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-card) var(--ui-radius-card) 0 0;
}
.sandbox-workspace-icon {
  flex-shrink: 0;
  font-size: 20px;
  color: var(--ui-muted);
}
.sandbox-workspace-details {
  min-width: 0;
}
.sandbox-workspace-name {
  color: var(--ui-ink);
  font-weight: 600;
  font-size: 14px;
  line-height: 1.5;
}
.sandbox-hint {
  color: var(--ui-muted);
  font-size: 12px;
  line-height: 1.6;
}
.sandbox-path {
  overflow-wrap: anywhere;
}
.sandbox-notice {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  color: var(--ui-muted);
  font-size: 12px;
  line-height: 1.6;
}
.sandbox-notice .el-icon {
  margin-top: 3px;
  flex-shrink: 0;
  color: var(--ui-accent);
}
.sandbox-toggle,
.sandbox-option,
.sandbox-section-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.sandbox-toggle > div,
.sandbox-option > div,
.sandbox-section-heading > div {
  min-width: 0;
}
.sandbox-toggle strong,
.sandbox-option strong,
.sandbox-section-heading strong {
  color: var(--ui-ink);
  font-size: 13px;
  line-height: 1.5;
}
.sandbox-toggle .el-switch,
.sandbox-option .el-switch,
.sandbox-section-heading .el-button {
  flex-shrink: 0;
}
.sandbox-config {
  min-width: 0;
}
.sandbox-config-loading {
  min-height: 140px;
}
.sandbox-config :deep(.el-tabs__header) {
  margin: 0 0 12px;
}
.sandbox-config :deep(.el-tabs__item) {
  height: 36px;
}
.sandbox-config :deep(.el-form-item) {
  margin-bottom: 16px;
}
.sandbox-config :deep(.el-form-item__label) {
  padding-bottom: 4px;
}
.sandbox-config :deep(.el-radio-group) {
  width: 100%;
  gap: 0 16px;
}
.sandbox-config :deep(.el-radio) {
  margin-right: 0;
  height: auto;
  min-height: 28px;
}
.sandbox-section-heading {
  margin-bottom: 8px;
}
.sandbox-resource-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}
.sandbox-resource-actions .el-button {
  margin: 0;
}
.sandbox-discovered {
  padding: 12px;
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-card);
  margin-bottom: 12px;
}
.sandbox-tool-option {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  line-height: 1.5;
}
.sandbox-tool-option .sandbox-path {
  width: 100%;
}
:global(.sandbox-tool-popper .el-select-dropdown__item) {
  height: auto;
  min-height: 40px;
  padding-top: 6px;
  padding-bottom: 6px;
  white-space: normal;
}
.sandbox-discovered :deep(.el-form-item) {
  margin-top: 12px;
}

.sandbox-rule-table {
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-card);
  margin-bottom: 8px;
}
.sandbox-rule-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 124px 36px;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
}
.sandbox-rule-row + .sandbox-rule-row {
  border-top: 1px solid var(--ui-line);
}
.sandbox-rule-row > * {
  min-width: 0;
}
.sandbox-rule-row > :last-child {
  justify-self: center;
  margin: 0;
}
.sandbox-table-heading {
  background: var(--ui-nav);
  border-radius: var(--ui-radius-card) var(--ui-radius-card) 0 0;
  font-size: 12px;
  font-weight: 500;
  color: var(--ui-muted);
}
.sandbox-env-row {
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.5fr) 36px;
}
.sandbox-option {
  padding: 12px 0;
  border-bottom: 1px solid var(--ui-line);
}
.sandbox-option:last-of-type {
  margin-bottom: 8px;
}
.sandbox-full-width {
  width: 100%;
}
.sandbox-footer,
.sandbox-footer-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.sandbox-footer {
  width: 100%;
  flex-wrap: wrap;
}
.sandbox-footer-actions {
  margin-left: auto;
}
.sandbox-footer-actions .el-button {
  margin: 0;
}
@media (max-width: 520px) {
  .sandbox-workspace,
  .sandbox-toggle {
    padding: 10px 12px;
  }
  .sandbox-rule-row {
    grid-template-columns: minmax(0, 1fr) 108px 28px;
    gap: 6px;
    padding: 6px;
  }
  .sandbox-env-row {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 28px;
  }
  .sandbox-section-heading {
    align-items: flex-start;
  }
  .sandbox-footer-actions {
    flex: 1;
    justify-content: flex-end;
  }
}
</style>
