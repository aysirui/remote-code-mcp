/** 本地页面凭据只对一次 Runtime 启动有效，与远程设备绑定凭据无关。 */
export const LOCAL_AUTH_RECOVERY =
  '本地管理凭据已失效或缺失。请在当前 Runtime 终端输入 o 并回车，或输入 l 获取一次性链接后在所需浏览器打开。非交互运行请使用当前启动时打印的完整链接（#token=）；若无法找回该链接，再重启 Runtime。仅刷新旧页面无法恢复。'

export class LocalAuthorizationError extends Error {
  constructor() {
    super(LOCAL_AUTH_RECOVERY)
    this.name = 'LocalAuthorizationError'
  }
}
