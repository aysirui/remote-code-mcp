import type { GitOperation } from '@rcm/protocol'

import type { OperationHandler } from '../operation'

import { gitBranchCreateOperation } from './tools/branch/create'
import { gitBranchDeleteOperation } from './tools/branch/delete'
import { gitBranchListOperation } from './tools/branch/list'
import { gitSwitchOperation } from './tools/branch/switch'
import { gitConfigListOperation } from './tools/config/list'
import { gitBlameOperation } from './tools/history/blame'
import { gitCommitOperation } from './tools/history/commit'
import { gitGrepOperation } from './tools/history/grep'
import { gitLogOperation } from './tools/history/log'
import { gitRevParseOperation } from './tools/history/rev-parse'
import { gitShowOperation } from './tools/history/show'
import { gitCherryPickOperation } from './tools/integration/cherry-pick'
import { gitMergeOperation } from './tools/integration/merge'
import { gitRevertOperation } from './tools/integration/revert'
import { gitFetchOperation } from './tools/remote/fetch'
import { gitRemoteListOperation } from './tools/remote/list'
import { gitPullOperation } from './tools/remote/pull'
import { gitPushOperation } from './tools/remote/push'
import { gitAddOperation } from './tools/staging/add'
import { gitStashApplyOperation } from './tools/stash/apply'
import { gitStashDropOperation } from './tools/stash/drop'
import { gitStashListOperation } from './tools/stash/list'
import { gitStashPopOperation } from './tools/stash/pop'
import { gitStashPushOperation } from './tools/stash/push'
import { gitTagCreateOperation } from './tools/tag/create'
import { gitTagDeleteOperation } from './tools/tag/delete'
import { gitTagListOperation } from './tools/tag/list'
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
  'git.blame': gitBlameOperation,
  'git.grep': gitGrepOperation,
  'git.rev_parse': gitRevParseOperation,
  'git.config_list': gitConfigListOperation,
  'git.branch_list': gitBranchListOperation,
  'git.branch_create': gitBranchCreateOperation,
  'git.branch_delete': gitBranchDeleteOperation,
  'git.switch': gitSwitchOperation,
  'git.tag_list': gitTagListOperation,
  'git.tag_create': gitTagCreateOperation,
  'git.tag_delete': gitTagDeleteOperation,
  'git.stash_list': gitStashListOperation,
  'git.stash_push': gitStashPushOperation,
  'git.stash_apply': gitStashApplyOperation,
  'git.stash_pop': gitStashPopOperation,
  'git.stash_drop': gitStashDropOperation,
  'git.merge': gitMergeOperation,
  'git.cherry_pick': gitCherryPickOperation,
  'git.revert': gitRevertOperation,
  'git.remote_list': gitRemoteListOperation,
  'git.fetch': gitFetchOperation,
  'git.pull': gitPullOperation,
  'git.push': gitPushOperation,
} satisfies Record<GitOperation, OperationHandler>
