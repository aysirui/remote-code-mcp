import type { GitOperation } from '@rcm/protocol'

import type { OperationHandler } from '../operation'

import { gitBranchListOperation } from './tools/branch/list'
import { gitSwitchOperation } from './tools/branch/switch'
import { gitConfigListOperation } from './tools/config/list'
import { gitCommitOperation } from './tools/history/commit'
import { gitLogOperation } from './tools/history/log'
import { gitShowOperation } from './tools/history/show'
import { gitPullOperation } from './tools/remote/pull'
import { gitPushOperation } from './tools/remote/push'
import { gitAddOperation } from './tools/staging/add'
import { gitDiffOperation } from './tools/worktree/diff'
import { gitLsFilesOperation } from './tools/worktree/ls-files'
import { gitRestoreOperation } from './tools/worktree/restore'
import { gitStatusOperation } from './tools/worktree/status'

/** 唯一 Git 操作路由表，新增工具必须有独立领域定义；类型检查保证全部 RPC 操作已注册。 */
export const gitHandlers = {
  'git.status': gitStatusOperation,
  'git.diff': gitDiffOperation,
  'git.ls_files': gitLsFilesOperation,
  'git.restore': gitRestoreOperation,
  'git.add': gitAddOperation,
  'git.commit': gitCommitOperation,
  'git.log': gitLogOperation,
  'git.show': gitShowOperation,
  'git.config_list': gitConfigListOperation,
  'git.branch_list': gitBranchListOperation,
  'git.switch': gitSwitchOperation,
  'git.pull': gitPullOperation,
  'git.push': gitPushOperation,
} satisfies Record<GitOperation, OperationHandler>
