<script setup lang="ts">
import { inject, onMounted, onUnmounted, ref } from 'vue'

import RuntimePage from '../../components/RuntimePage.vue'
import RuntimePanel from '../../components/RuntimePanel.vue'
import type { RuntimeContext } from '../../composables/use-runtime-console'

const { status, writeApprovals, answerWriteApproval } = inject<RuntimeContext>('runtime')!

/** 实时显示剩余有效期，并在提交期间锁定当前卡片，避免重复决定。 */
const now = ref(Date.now())
const submitting = ref(new Set<string>())
let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  timer = setInterval(() => {
    now.value = Date.now()
  }, 1000)
})
onUnmounted(() => {
  if (timer) clearInterval(timer)
})
function remaining(expiresAt: number) {
  const seconds = Math.max(0, Math.ceil((expiresAt - now.value) / 1000))
  return seconds ? `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒后失效` : '已失效，等待清理'
}
async function answer(id: string, approved: boolean) {
  if (submitting.value.has(id)) return
  submitting.value.add(id)
  try {
    await answerWriteApproval(id, approved)
  } finally {
    submitting.value.delete(id)
  }
}

/** 将内部 RPC 名称转换为用户能直接理解的操作标题。 */
function operationTitle(operation: string) {
  const labels: Record<string, string> = {
    'file.write': '修改文件',
    'file.mkdir': '创建目录',
    'file.move': '移动文件或目录',
    'file.delete': '删除文件或目录',
    'file.read': '读取文件',
    'file.list': '读取目录',
    'file.stat': '读取文件属性',
    'file.search': '搜索文件内容',
    'git.add': '添加 Git 暂存内容',
    'git.commit': '创建 Git 提交',
    'git.status': '读取 Git 状态',
    'git.log': '读取 Git 提交历史',
    'git.diff': '读取 Git 差异',
    'command.run': '执行本机命令',
    'command.list': '读取本地命令清单',
  }
  return labels[operation] || '本地操作'
}

/** 将审批时间格式化为本地时间，便于区分连续到达的请求。 */
function formatTime(timestamp: number) {
  return new Date(timestamp).toLocaleTimeString()
}

/** 统一展示文件写入体积，避免小文件也出现冗长字节数。 */
function formatBytes(bytes: number) {
  if (!bytes) return ''
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
}
</script>

<template>
  <RuntimePage
    title="本地操作审批"
    description="集中处理需要人工确认的请求，每次审批仅对当前操作有效。">
    <template #actions>
      <el-tag size="large" :type="writeApprovals.length ? 'warning' : 'info'" effect="plain">
        待处理 {{ writeApprovals.length }} 项
      </el-tag>
    </template>
    <section class="connection-strip">
      <span class="connection-dot" :class="{ online: status.online }"></span>
      <div class="connection-copy">
        <strong>{{ status.serverName || '尚未选择服务器' }}</strong>
        <span>{{ status.gateway || '未配置服务器' }}</span>
      </div>
      <span class="connection-state">{{ status.online ? '设备在线' : '设备离线' }}</span>
    </section>

    <el-alert
      v-if="writeApprovals.length"
      type="warning"
      :closable="false"
      title="请逐项核对请求内容"
      description="审批仅对当前这一次请求有效。请在请求有效期内处理，切换服务器或断开连接也会取消审批。" />
    <section v-if="writeApprovals.length" class="approval-list">
      <article v-for="approval in writeApprovals" :key="approval.id" class="approval-card">
        <div class="card-topline">
          <div class="operation-heading">
            <span class="operation-symbol">
              {{
                approval.operation === 'file.delete'
                  ? '−'
                  : approval.operation.startsWith('git.')
                    ? 'G'
                    : approval.operation === 'command.run'
                      ? '>_'
                      : 'F'
              }}
            </span>
            <div>
              <h2>{{ operationTitle(approval.operation) }}</h2>
              <span class="request-time">请求于 {{ formatTime(approval.createdAt) }}</span>
            </div>
          </div>
          <el-tag size="small" type="warning" effect="plain">等待确认</el-tag>
        </div>

        <div class="workspace-block">
          <span class="field-label">工作区</span>
          <strong>{{ approval.workspaceName }}</strong>
          <span v-if="!approval.command" class="workspace-id">ID：{{ approval.workspaceId }}</span>
        </div>

        <template v-if="approval.command">
          <div class="target-block">
            <span class="field-label">完整命令</span>
            <code class="command-text">{{ approval.command.text }}</code>
          </div>
          <dl class="command-details">
            <div v-if="approval.command.reason">
              <dt>审批原因</dt>
              <dd>{{ approval.command.reason }}</dd>
            </div>
            <div>
              <dt>工作目录</dt>
              <dd>
                <code>{{ approval.command.cwd }}</code>
              </dd>
            </div>
            <div v-if="!approval.command.registered">
              <dt>授权范围</dt>
              <dd>仅本次，不会登记到命令列表。</dd>
            </div>
          </dl>
        </template>
        <div v-else class="target-block">
          <span class="field-label">操作目标</span>
          <code>{{ approval.path || '—' }}</code>
        </div>

        <div v-if="approval.operation === 'file.delete'" class="impact-grid">
          <div class="impact-item">
            <span class="field-label">影响条目</span>
            <strong>{{ approval.itemCount }}</strong>
          </div>
          <div class="impact-item">
            <span class="field-label">删除方式</span>
            <strong>{{ approval.preview.includes('递归') ? '递归删除' : '单项删除' }}</strong>
          </div>
          <div class="impact-item">
            <span class="field-label">可撤销性</span>
            <strong class="irreversible">不可保证恢复</strong>
          </div>
        </div>
        <div v-else-if="approval.bytes" class="impact-summary">
          <span>写入内容大小</span>
          <strong>{{ formatBytes(approval.bytes) }}</strong>
        </div>

        <details v-if="approval.preview" class="detail-panel">
          <summary>查看操作详情</summary>
          <pre>{{ approval.preview }}</pre>
          <span v-if="approval.truncated" class="truncated-note">
            内容较长，仅展示前 2000 个字符。
          </span>
        </details>

        <footer class="approval-actions">
          <span class="expiry-note">{{ remaining(approval.expiresAt) }}</span>
          <div class="runtime-actions">
            <el-button
              plain
              :disabled="submitting.has(approval.id) || now >= approval.expiresAt"
              @click="answer(approval.id, false)">
              拒绝
            </el-button>
            <el-button
              :disabled="submitting.has(approval.id) || now >= approval.expiresAt"
              :loading="submitting.has(approval.id)"
              type="primary"
              @click="answer(approval.id, true)">
              批准本次操作
            </el-button>
          </div>
        </footer>
      </article>
    </section>

    <RuntimePanel v-else class="runtime-empty">
      <el-empty description="当前没有待审批操作">
        <p class="muted empty-hint">新的本地访问或修改请求到达时，会显示在这里。</p>
      </el-empty>
    </RuntimePanel>

    <p class="privacy-note">
      启用渠道通知时，机器人会收到审批详情和需要提醒的执行结果。文件正文仅在 Runtime 查看。
    </p>
  </RuntimePage>
</template>

<style scoped>
.connection-strip {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px var(--runtime-panel-padding);
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-card);
  background: var(--ui-surface);
}
.connection-dot {
  width: 8px;
  height: 8px;
  flex: 0 0 auto;
  border-radius: 50%;
  background: #a0a9b7;
}
.connection-dot.online {
  background: #16a36a;
  box-shadow: 0 0 0 3px #e5f6ee;
}
.connection-copy {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 4px;
}
.connection-copy strong {
  font-size: 12px;
  font-weight: 650;
}
.connection-copy span {
  overflow: hidden;
  color: var(--ui-muted);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.connection-state {
  color: var(--ui-muted);
  font-size: 12px;
  white-space: nowrap;
}
.approval-list {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.approval-card {
  overflow: hidden;
  padding: var(--runtime-panel-padding) var(--runtime-panel-padding) 0;
  border: 1px solid var(--ui-line);
  border-radius: var(--ui-radius-card);
  background: var(--ui-surface);
}
.card-topline {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.operation-heading {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 12px;
}
.operation-symbol {
  display: flex;
  width: 36px;
  height: 36px;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  border-radius: var(--ui-radius-card);
  background: #edf4ff;
  color: #3269bd;
  font-size: 17px;
  font-weight: 750;
}
.operation-heading h2 {
  margin: 0;
  font-size: var(--runtime-section-title-size);
  font-weight: 600;
}
.request-time {
  display: block;
  margin-top: 4px;
  color: var(--ui-muted);
  font-size: 12px;
}
.target-block .command-text {
  white-space: pre-wrap;
  font-size: 13px;
}
.command-details {
  margin: 12px 0 0;
  display: grid;
  gap: 8px;
  font-size: 13px;
}
.command-details > div {
  display: grid;
  grid-template-columns: 5em minmax(0, 1fr);
  gap: 8px;
}
.command-details dt {
  color: #475569;
}
.command-details dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.workspace-block,
.target-block {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px 12px;
  margin-top: 16px;
}
.field-label {
  color: var(--ui-muted);
  font-size: 12px;
  font-weight: 600;
}
.workspace-block strong {
  color: #263447;
  font-size: 12px;
  font-weight: 650;
}
.workspace-id {
  color: var(--ui-muted);
  font-size: 12px;
}
.target-block {
  align-items: flex-start;
  flex-direction: column;
  gap: 8px;
}
.target-block code {
  box-sizing: border-box;
  width: 100%;
  overflow-wrap: anywhere;
  padding: 12px;
  border: 1px solid #edf0f4;
  border-radius: var(--ui-radius-card);
  background: #f8fafc;
  color: #344256;
  font-size: 12px;
}
.impact-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin-top: 12px;
}
.impact-item {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 6px;
  padding: 12px;
  border: 1px solid #edf0f4;
  border-radius: var(--ui-radius-card);
}
.impact-item strong {
  overflow-wrap: anywhere;
  color: #344256;
  font-size: 12px;
  font-weight: 650;
}
.impact-item .irreversible {
  color: #bd3e34;
  font-size: 12px;
}
.impact-summary {
  display: flex;
  justify-content: space-between;
  margin-top: 12px;
  color: var(--ui-muted);
  font-size: 12px;
}
.impact-summary strong {
  color: #344256;
}
.detail-panel {
  margin-top: 12px;
  border-top: 1px solid #edf0f4;
}
.detail-panel summary {
  padding: 12px 0;
  color: #526176;
  cursor: pointer;
  font-size: 12px;
  font-weight: 600;
}
.detail-panel pre {
  max-height: 190px;
  overflow: auto;
  margin: 0 0 8px;
  padding: 12px;
  border-radius: var(--ui-radius-card);
  background: #f7f9fc;
  color: #445166;
  font:
    12px/1.65 ui-monospace,
    SFMono-Regular,
    Menlo,
    monospace;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.truncated-note {
  display: block;
  margin-bottom: 8px;
  color: #9a7a39;
  font-size: 12px;
}
.approval-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 16px calc(-1 * var(--runtime-panel-padding)) 0;
  padding: 12px var(--runtime-panel-padding);
  border-top: 1px solid #edf0f4;
  background: var(--ui-nav);
}
.expiry-note {
  color: var(--ui-muted);
  font-size: 12px;
}
.privacy-note {
  margin: 0;
  color: var(--ui-muted);
  font-size: 12px;
  text-align: left;
}

.empty-hint {
  margin: 0;
}
.detail-panel summary:focus-visible {
  outline: 2px solid var(--ui-accent);
  outline-offset: 3px;
}
@media (max-width: 760px) {
  .approval-actions {
    flex-wrap: wrap;
  }
  .approval-actions .runtime-actions {
    margin-left: auto;
  }
  .impact-grid {
    grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  }
}
</style>
