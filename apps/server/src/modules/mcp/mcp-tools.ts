import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'

import type { Resource } from '../../infrastructure/resource/resource'
import type { DeviceQueryService } from '../device/query/query.service'
import type { TaskResultService } from '../task/task-result.service'

import { commandList } from './tools/command/list'
import { commandRun } from './tools/command/run'
import { deviceList } from './tools/device/list'
import { fileCopy } from './tools/file/copy'
import { fileDelete } from './tools/file/delete'
import { fileFind } from './tools/file/find'
import { fileList } from './tools/file/list'
import { fileMkdir } from './tools/file/mkdir'
import { fileMove } from './tools/file/move'
import { filePreview, filePreviewResource } from './tools/file/preview'
import { fileRead } from './tools/file/read'
import { fileSearch } from './tools/file/search'
import { fileStat } from './tools/file/stat'
import { fileWrite } from './tools/file/write'
import { gitBranchCreate } from './tools/git/branch/create'
import { gitBranchDelete } from './tools/git/branch/delete'
import { gitBranchList } from './tools/git/branch/list'
import { gitSwitch } from './tools/git/branch/switch'
import { gitConfigList } from './tools/git/config/list'
import { gitBlame } from './tools/git/history/blame'
import { gitCommit } from './tools/git/history/commit'
import { gitGrep } from './tools/git/history/grep'
import { gitLog } from './tools/git/history/log'
import { gitRevParse } from './tools/git/history/rev-parse'
import { gitShow } from './tools/git/history/show'
import { gitCherryPick } from './tools/git/integration/cherry-pick'
import { gitMerge } from './tools/git/integration/merge'
import { gitRevert } from './tools/git/integration/revert'
import { gitFetch } from './tools/git/remote/fetch'
import { gitRemoteList } from './tools/git/remote/list'
import { gitPull } from './tools/git/remote/pull'
import { gitPush } from './tools/git/remote/push'
import { gitAdd } from './tools/git/staging/add'
import { gitStashApply } from './tools/git/stash/apply'
import { gitStashDrop } from './tools/git/stash/drop'
import { gitStashList } from './tools/git/stash/list'
import { gitStashPop } from './tools/git/stash/pop'
import { gitStashPush } from './tools/git/stash/push'
import { gitTagCreate } from './tools/git/tag/create'
import { gitTagDelete } from './tools/git/tag/delete'
import { gitTagList } from './tools/git/tag/list'
import { gitDiff } from './tools/git/worktree/diff'
import { gitLsFiles } from './tools/git/worktree/ls-files'
import { gitRestore } from './tools/git/worktree/restore'
import { gitStatus } from './tools/git/worktree/status'
import type { McpToolContext } from './tools/register'
import { register } from './tools/register'
import { taskReportResult } from './tools/task/report-result'
import { workspaceList } from './tools/workspace/list'

/** 为当前用户与客户端注册工具，保留领取文件地址时的签发授权复查。 */
export function registerMcpTools(
  server: McpServer,
  services: Pick<McpToolContext, 'rpc' | 'connections' | 'transfers'>,
  deviceQuery: DeviceQueryService,
  userId: string,
  clientId: string,
  authorizeTransfer: () => Promise<void>,
  resource: Resource,
  taskResults: TaskResultService,
) {
  const context = { ...services, deviceQuery, userId, clientId, authorizeTransfer, taskResults }
  const { name, uri, mimeType, description, path } = filePreviewResource
  server.registerResource(name, uri, { mimeType, description }, async () => ({
    contents: [{ uri, mimeType, text: resource.text(path) }],
  }))

  register(server, deviceList, context)
  register(server, workspaceList, context)

  register(server, fileList, context)
  register(server, fileStat, context)
  register(server, fileRead, context)
  register(server, fileSearch, context)
  register(server, fileFind, context)
  register(server, fileWrite, context)
  register(server, fileMkdir, context)
  register(server, fileMove, context)
  register(server, fileCopy, context)
  register(server, fileDelete, context)
  register(server, filePreview, context)

  // 工作树、暂存及提交历史
  register(server, gitStatus, context)
  register(server, gitDiff, context)
  register(server, gitLsFiles, context)
  register(server, gitRestore, context)
  register(server, gitAdd, context)
  register(server, gitCommit, context)
  register(server, gitLog, context)
  register(server, gitShow, context)
  register(server, gitBlame, context)
  register(server, gitGrep, context)
  register(server, gitRevParse, context)
  register(server, gitConfigList, context)

  // 分支、标签及储藏
  register(server, gitBranchList, context)
  register(server, gitBranchCreate, context)
  register(server, gitBranchDelete, context)
  register(server, gitSwitch, context)
  register(server, gitTagList, context)
  register(server, gitTagCreate, context)
  register(server, gitTagDelete, context)
  register(server, gitStashList, context)
  register(server, gitStashPush, context)
  register(server, gitStashApply, context)
  register(server, gitStashPop, context)
  register(server, gitStashDrop, context)

  // 提交集成及远程同步
  register(server, gitMerge, context)
  register(server, gitCherryPick, context)
  register(server, gitRevert, context)
  register(server, gitRemoteList, context)
  register(server, gitFetch, context)
  register(server, gitPull, context)
  register(server, gitPush, context)

  register(server, commandList, context)
  register(server, commandRun, context)
  register(server, taskReportResult, context)
}
