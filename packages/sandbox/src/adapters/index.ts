import { mxcAdapter } from './mxc'
import type { SandboxAdapter } from './types'

/** 仅首选 MXC；未来可在此按能力选取等价实现，不允许宿主执行回退。 */
export function resolveAdapter(): SandboxAdapter {
  return mxcAdapter
}
