import { ToolInputs } from '@rcm/protocol'

import type { OperationHandler } from '../../operation'
import { listCommands } from '../core/registry'

export const commandListOperation = {
  async validate(_w, raw) {
    ToolInputs['command.list'].parse(raw)
  },
  approval(_w, raw) {
    ToolInputs['command.list'].parse(raw)
    return { path: '本地命令注册表', preview: '列出已登记的固定命令' }
  },
  async execute(w, raw) {
    ToolInputs['command.list'].parse(raw)
    // 仅公开命令 ID 和名称；实际程序及参数留在本机审批中。
    return listCommands(w).map(({ id, name }) => ({ id, name }))
  },
} satisfies OperationHandler
