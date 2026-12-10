import { createRouter, createWebHistory } from 'vue-router'

import RuntimeApprovalsPage from './views/approvals/index.vue'
import RuntimeConnectionPage from './views/connection/index.vue'
import RuntimeNotificationsPage from './views/notifications/index.vue'
import RuntimeWorkspacesPage from './views/workspaces/index.vue'

/** 本地管理路由共用一个 Runtime/SSE 会话，切换页面不会重复订阅事件。 */
export function createRuntimeRouter(acceptFragment: (hash: string) => boolean) {
  const router = createRouter({
    history: createWebHistory(),
    // 页面之间从同一内容起点展示；浏览器前进/后退仍恢复原滚动位置。
    scrollBehavior(to, from, savedPosition) {
      if (savedPosition) return savedPosition
      return to.path !== from.path ? { top: 0, left: 0 } : false
    },
    routes: [
      { path: '/', redirect: '/connection' },
      { path: '/connection', name: 'connection', component: RuntimeConnectionPage },
      { path: '/workspaces', name: 'workspaces', component: RuntimeWorkspacesPage },
      { path: '/notifications', name: 'notifications', component: RuntimeNotificationsPage },
      { path: '/approvals', name: 'approvals', component: RuntimeApprovalsPage },
      { path: '/:pathMatch(.*)*', redirect: '/connection' },
    ],
  })
  // 同一标签页重新打开认证链接也必须交换凭据，并清除路由中的片段。
  router.beforeEach((to) => {
    if (acceptFragment(to.hash)) return { path: to.path, query: to.query, hash: '', replace: true }
  })
  return router
}
