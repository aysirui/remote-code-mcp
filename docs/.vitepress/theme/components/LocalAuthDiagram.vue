<script setup lang="ts">
const entries = [
  {
    name: '终端 open',
    description: '打开默认浏览器',
    path: 'M3 4h18v16H3z M7 8l4 4-4 4 M13 16h4',
  },
  {
    name: '终端 link',
    description: '复制一次性链接',
    path: 'M10 13l4-4 M8 16l-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0 M16 8l1-1a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0',
  },
  {
    name: '系统通知',
    description: '查看审批详情',
    path: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9 M10 21h4',
  },
]

const steps = [
  { name: 'LocalUiLauncher', description: '统一的本地页面启动服务' },
  { name: 'LocalLaunchTickets', description: '签发短期一次性凭据 · 30 秒 / 120 秒有效' },
  { name: '浏览器访问本地链接', description: '读取并清除 #launch 凭据片段' },
  { name: 'POST /local/api/launch', description: '校验 Host、Origin 及一次性凭据，交换管理 Token' },
]
</script>

<template>
  <figure
    class="auth-diagram"
    aria-label="Runtime 本地管理认证流程：终端及系统通知统一签发一次性凭据，浏览器通过本地 API 交换管理 Token">
    <div class="entry-grid">
      <div v-for="entry in entries" :key="entry.name" class="node entry">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="entry.path" /></svg>
        <strong>{{ entry.name }}</strong>
        <small>{{ entry.description }}</small>
      </div>
    </div>
    <div class="merge" aria-hidden="true">
      <svg viewBox="0 0 300 42" preserveAspectRatio="none">
        <path d="M50 1v13h200V1 M150 1v38 M145 33l5 6 5-6" />
      </svg>
    </div>
    <template v-for="step in steps" :key="step.name">
      <div class="node">
        <strong>{{ step.name }}</strong>
        <small>{{ step.description }}</small>
      </div>
      <div class="connection" aria-hidden="true">
        <svg viewBox="0 0 20 32"><path d="M10 2v28 M5 24l5 6 5-6" /></svg>
      </div>
    </template>
    <div class="node destination">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3" y="4" width="18" height="13" rx="2" />
        <path d="M12 17v4 M8 21h8" />
      </svg>
      <strong>Runtime 本地管理页面</strong>
      <small>自动登录 · Token 存于标签页 sessionStorage</small>
      <small>后续请求携带 Bearer Token · 重启 Runtime 后失效</small>
    </div>
    <figcaption>本地管理认证流程 · 仅限本机回环地址 · 无需将管理 Token 写入磁盘</figcaption>
  </figure>
</template>

<style scoped>
.auth-diagram {
  margin: 24px 0;
  padding: 18px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 16px;
  background: var(--vp-c-bg-soft);
  color: var(--vp-c-text-1);
  line-height: 1.5;
}
.entry-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.node {
  display: flex;
  min-width: 0;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 16px 10px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  background: var(--vp-c-bg);
  text-align: center;
}
.node strong {
  font-size: 16px;
  font-weight: 650;
  overflow-wrap: anywhere;
}
.node small {
  color: var(--vp-c-text-2);
  font-size: 13px;
  overflow-wrap: anywhere;
}
.auth-diagram svg {
  width: 25px;
  height: 25px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.merge,
.connection {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--vp-c-text-3);
}
.merge {
  height: 42px;
}
.merge svg {
  width: 100%;
  height: 100%;
}
.merge path {
  vector-effect: non-scaling-stroke;
  stroke-width: 1;
}
.connection {
  height: 36px;
}
.connection svg {
  width: 20px;
  height: 32px;
}
.destination {
  background: var(--vp-c-bg-alt);
}
.auth-diagram figcaption {
  margin-top: 14px;
  color: var(--vp-c-text-2);
  text-align: center;
  font-size: 12px;
}
@media (max-width: 520px) {
  .auth-diagram {
    padding: 10px;
  }
  .entry-grid {
    gap: 4px;
  }
  .node {
    padding: 12px 5px;
  }
  .node strong {
    font-size: 14px;
  }
  .node small {
    font-size: 11px;
  }
}
</style>
