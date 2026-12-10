import { ref } from 'vue'

import { requestLocal } from '../api/http'

/** 本地会话仍保存在标签页 sessionStorage；启动 Ticket 只用于一次性交换。 */
export function useLocalSession(browser: Window = window) {
  const token = ref(browser.sessionStorage.getItem('rcm_key') || '')
  const authorizationExpired = ref(false)
  const launchPending = ref(false)
  let revision = 0

  function accept(key: string) {
    token.value = key
    browser.sessionStorage.setItem('rcm_key', key)
    authorizationExpired.value = false
  }

  function clear() {
    token.value = ''
    browser.sessionStorage.removeItem('rcm_key')
    authorizationExpired.value = true
  }

  function acceptFragment(hash: string) {
    const params = new URLSearchParams(hash.slice(1))
    const key = params.get('token')
    const ticket = params.get('launch')
    if (!key && !ticket) return false
    const current = ++revision
    if (key) {
      launchPending.value = false
      accept(key)
      return true
    }
    launchPending.value = true
    void requestLocal<{ token: string }>('launch', ticket!, 'POST')
      .then((result) => {
        if (current === revision) accept(result.token)
      })
      .catch(() => {
        // 无效 Ticket 不应覆盖已经建立的有效会话。
        if (current === revision && !token.value) authorizationExpired.value = true
      })
      .finally(() => {
        if (current === revision) launchPending.value = false
      })
    return true
  }

  // 在 Router 初始化前移除初始凭据，避免路由重定向或历史记录保留凭据。
  if (acceptFragment(browser.location.hash)) {
    browser.history.replaceState(null, '', browser.location.pathname + browser.location.search)
  }
  return { token, authorizationExpired, launchPending, acceptFragment, clear }
}

export type LocalSession = ReturnType<typeof useLocalSession>
