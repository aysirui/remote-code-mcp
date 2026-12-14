import { DEFAULT_SETTINGS, type RuntimeSettings, ToolInputs } from '@rcm/protocol'

import type { LocalWorkspace } from '../../../../workspace/state'
import type { OperationHandler } from '../../../operation'
import { displayConfigKey, inspectGitConfiguration, safeConfigKey } from '../../core/config-policy'
import { assertGitMetadata, gitEnv } from '../../core/executor'
import { gitDeadline } from '../../core/timeout'

/** 只读取经过安全化的本地键名，允许诊断配置拦截但不加载外部配置或执行其他 Git 子命令。 */
export async function gitConfigList(
  workspace: LocalWorkspace,
  settings: RuntimeSettings = DEFAULT_SETTINGS,
  rpcDeadline?: number,
) {
  const deadline = gitDeadline(settings.gitReadTimeoutMs, rpcDeadline)
  const root = await assertGitMetadata(workspace)
  const { keys } = await inspectGitConfiguration(root, gitEnv(), deadline)
  const entries = [
    ...new Map(
      keys.map((key) => {
        const status = safeConfigKey(key) ? ('allowed' as const) : ('blocked' as const)
        const entry = { key: displayConfigKey(key), status }
        return [entry.key + ':' + status, entry] as const
      }),
    ).values(),
  ].sort((a, b) =>
    a.status === b.status ? a.key.localeCompare(b.key) : a.status === 'blocked' ? -1 : 1,
  )
  return {
    entries: entries.slice(0, 200),
    total: entries.length,
    blockedCount: entries.filter((entry) => entry.status === 'blocked').length,
    truncated: entries.length > 200,
  }
}

export const gitConfigListOperation = {
  async validate(workspace, raw) {
    ToolInputs['git.config_list'].parse(raw)
    await assertGitMetadata(workspace)
  },
  approval() {
    return { path: 'Git 仓库配置', preview: '查询安全化配置键名和拦截项（不读取配置值）' }
  },
  async execute(workspace, raw, settings, { deadline }) {
    ToolInputs['git.config_list'].parse(raw)
    return gitConfigList(workspace, settings, deadline)
  },
} satisfies OperationHandler
