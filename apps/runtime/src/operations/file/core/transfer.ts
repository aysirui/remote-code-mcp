/** 设备传输仅回连已配对 Server，并在网络或授权失效时终止。 */
export interface FileTransferContext {
  /** 当前已配对 Server 的 HTTP(S) 地址。 */
  gateway: string
  /** 连接关闭或本次请求过期时中止传输。 */
  signal: AbortSignal
  /** 在覆盖目标前校验当前连接和工作区授权。 */
  assertActive: () => void
}

/** 将经校验的传输标识绑定到当前 Server 地址。 */
export function transferUrl(gateway: string, id: string): URL {
  return new URL('/mcp/files/' + id + '/device', gateway)
}
