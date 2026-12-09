import fs from 'node:fs/promises'

import {
  type CommandAudit,
  type CommandExecutionInfo,
  DEFAULT_SETTINGS,
  type GitCommitReceipt,
  type RpcRequest,
  ToolInputs,
  type ToolOutput,
  ToolOutputs,
} from '@rcm/protocol'

import { assertSafeRelativePath, isSensitive, resolveSafe } from '../workspace/path-safety'
import { type LocalWorkspace, policyForOperation } from '../workspace/state'

import { CommandResultError, runCheckedCommand } from './command/command-operations'
import { commandRequiresApproval } from './command/command-policy'
import { listCommands } from './command/command-registry'
import {
  deleteChecked,
  type FileTransferContext,
  HIGH_RISK_DELETE_THRESHOLD,
  inspectDeleteTarget,
  mkdirChecked,
  moveChecked,
  readWorkspaceFile,
  searchChecked,
  statWorkspaceFile,
  writeWorkspaceFile,
} from './file/file-operations'
import {
  assertWorkspaceGitRoot,
  gitAdd,
  gitApprovalContext,
  gitCommit,
  gitDiff,
  gitLog,
  gitStatus,
} from './git/git-operations'

/** 工作区访问权限的唯一校验入口，供请求处理和执行器复用。 */
export function assertRequestAccess(w: LocalWorkspace, req: RpcRequest): void {
  if (req.workspaceId !== w.id) throw Error('WORKSPACE_ID_MISMATCH')
  if (req.deadlineAt < Date.now()) throw Error('REQUEST_EXPIRED')
  if (!w.enabled) throw Error('WORKSPACE_DISABLED')
  if (policyForOperation(w, req.operation) === 'deny') throw Error('POLICY_DENIED')
}

/** 在审批前执行参数与路径 Hard Deny 检查；该函数不产生文件系统副作用。 */
export async function validateOperationSafety(w: LocalWorkspace, req: RpcRequest): Promise<void> {
  switch (req.operation) {
    case 'file.list': {
      const p = ToolInputs['file.list'].parse(req.payload)
      await resolveSafe(w, p.path)
      return
    }
    case 'file.stat': {
      const payload = ToolInputs['file.stat'].parse(req.payload)
      await resolveSafe(w, payload.path, false, 'metadata')
      return
    }
    case 'file.read': {
      const p = ToolInputs['file.read'].parse(req.payload)
      if (p.encoding !== 'utf8' && !p.transfer) throw Error('INVALID_TOOL_ARGUMENTS')
      await resolveSafe(w, p.path)
      return
    }
    case 'file.search': {
      const p = ToolInputs['file.search'].parse(req.payload)
      await resolveSafe(w, p.path)
      return
    }
    case 'file.write': {
      const p = ToolInputs['file.write'].parse(req.payload)
      if (
        p.encoding === 'utf8' &&
        Buffer.byteLength(p.content ?? '', 'utf8') >
          (req.settings ?? DEFAULT_SETTINGS).fileTextLimitBytes
      )
        throw Error('FILE_TOO_LARGE')
      if (p.size !== undefined && p.size > (req.settings ?? DEFAULT_SETTINGS).fileBinaryLimitBytes)
        throw Error('FILE_TOO_LARGE')
      if (p.encoding === 'stream' && !p.transfer) throw Error('INVALID_TOOL_ARGUMENTS')
      await resolveSafe(w, p.path, true)
      return
    }
    case 'file.mkdir': {
      const p = ToolInputs['file.mkdir'].parse(req.payload)
      assertSafeRelativePath(p.path)
      const parts = p.path.split('/')
      if (!p.recursive) {
        await resolveSafe(w, parts.slice(0, -1).join('/') || '.')
      } else {
        // 递归创建只允许从最近一个真实存在且已验证的父目录向下创建。
        let parentFound = false
        for (let length = parts.length - 1; length >= 0; length--) {
          const parent = parts.slice(0, length).join('/') || '.'
          try {
            await resolveSafe(w, parent)
            parentFound = true
            break
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
          }
        }
        if (!parentFound) throw Error('HARD_DENY_INVALID_PARENT')
      }
      return
    }
    case 'file.move': {
      const p = ToolInputs['file.move'].parse(req.payload)
      await resolveSafe(w, p.from)
      await resolveSafe(w, p.to, true)
      return
    }
    case 'file.delete': {
      const p = ToolInputs['file.delete'].parse(req.payload)
      assertSafeRelativePath(p.path)
      const target = await resolveSafe(w, p.path)
      if (
        p.recursive &&
        (await inspectDeleteTarget(target, req.settings)).entryCount >
          Math.min(
            HIGH_RISK_DELETE_THRESHOLD,
            (req.settings ?? DEFAULT_SETTINGS).fileDeleteMaxEntries,
          )
      )
        throw Error('HIGH_RISK_DELETE_DENIED')
      return
    }
    case 'git.status':
    case 'git.log':
    case 'git.diff':
      ToolInputs[req.operation].parse(req.payload)
      await assertWorkspaceGitRoot(w)
      return
    case 'git.add': {
      const p = ToolInputs['git.add'].parse(req.payload)
      await gitApprovalContext(w, req.operation, p, req.settings)
      return
    }
    case 'git.commit': {
      const p = ToolInputs['git.commit'].parse(req.payload)
      await gitApprovalContext(w, req.operation, p, req.settings)
      return
    }
    case 'command.list':
      ToolInputs['command.list'].parse(req.payload)
      return
    case 'command.run': {
      await resolveSafe(w, '.')
      commandRequiresApproval(w, req.payload)
      return
    }
  }
}

/** Runtime 工具调度，使用共享输入契约校验请求，并在返回前校验原始操作结果。
 * 每次请求先校验工作区 ID、截止时间、所属类别的策略及 Zod 参数，
 * 再调用文件/Git/Command 各自的领域执行器；拒绝任意 Shell。
 * @param w 本机已授权工作区，提供路径、权限及策略。
 * @param req 待执行的 RPC 请求，包含工作区标识、操作、参数和截止时间。
 * @param approvalResourceHash 本机审批绑定的资源指纹，用于执行前检查资源是否变化。
 * @param onCommandExecution 命令实际执行时接收脱敏审计元数据的回调。
 * @param fileTransfer 文件流连接上下文，仅用于经过设备授权的二进制操作。
 * @returns 符合对应 ToolOutputs 契约的原始业务结果，不含 MCP 包装。
 */
export async function execute(
  w: LocalWorkspace,
  req: RpcRequest,
  approvalResourceHash?: string,
  onCommandExecution?: (command: CommandAudit) => void,
  fileTransfer?: FileTransferContext,
  onCommandExecutionInfo?: (info: CommandExecutionInfo) => void,
  onGitCommitReceipt?: (receipt: GitCommitReceipt) => void,
): Promise<ToolOutput> {
  assertRequestAccess(w, req)
  await validateOperationSafety(w, req)
  const settings = req.settings ?? DEFAULT_SETTINGS
  let data: unknown
  switch (req.operation) {
    case 'file.list': {
      const payload = ToolInputs['file.list'].parse(req.payload)
      const filename = await resolveSafe(w, payload.path)
      const stat = await fs.lstat(filename)
      if (!stat.isDirectory()) throw Error('NOT_DIRECTORY')
      data = (await fs.readdir(filename, { withFileTypes: true }))
        .filter((e) => !isSensitive(e.name) && !e.isSymbolicLink())
        .slice(0, settings.fileListMaxEntries)
        .map((e) => ({ name: e.name, type: e.isDirectory() ? 'directory' : 'file' }))
      break
    }
    case 'file.stat': {
      const payload = ToolInputs['file.stat'].parse(req.payload)
      data = await statWorkspaceFile(w, payload.path)
      break
    }
    case 'file.read': {
      const payload = ToolInputs['file.read'].parse(req.payload)
      data = await readWorkspaceFile(
        w,
        payload.path,
        payload.encoding,
        payload.transfer,
        fileTransfer,
        payload.mediaPreview,
        settings,
      )
      break
    }
    case 'file.search': {
      const payload = ToolInputs['file.search'].parse(req.payload)
      data = await searchChecked(w, payload.path, payload.query, settings)
      break
    }
    case 'file.write': {
      const payload = ToolInputs['file.write'].parse(req.payload)
      data = await writeWorkspaceFile(
        w,
        payload.path,
        payload.content,
        payload.encoding,
        payload.expectedSha256,
        payload.size,
        payload.transfer,
        fileTransfer,
        settings,
      )
      break
    }
    case 'file.mkdir': {
      const payload = ToolInputs['file.mkdir'].parse(req.payload)
      data = await mkdirChecked(w, payload.path, payload.recursive)
      break
    }
    case 'file.move': {
      const payload = ToolInputs['file.move'].parse(req.payload)
      data = await moveChecked(w, payload.from, payload.to, settings)
      break
    }
    case 'file.delete': {
      const payload = ToolInputs['file.delete'].parse(req.payload)
      data = await deleteChecked(
        w,
        payload.path,
        payload.recursive,
        payload.expectedSha256,
        approvalResourceHash,
        settings,
      )
      break
    }
    case 'git.status':
      ToolInputs['git.status'].parse(req.payload)
      data = await gitStatus(w, settings)
      break
    case 'git.log': {
      const payload = ToolInputs['git.log'].parse(req.payload)
      data = await gitLog(w, payload.limit, settings)
      break
    }
    case 'git.diff': {
      const payload = ToolInputs['git.diff'].parse(req.payload)
      data = await gitDiff(w, settings, payload)
      break
    }
    case 'git.add': {
      const payload = ToolInputs['git.add'].parse(req.payload)
      data = await gitAdd(w, payload.paths, approvalResourceHash, settings)
      break
    }
    case 'git.commit': {
      const payload = ToolInputs['git.commit'].parse(req.payload)
      const committed = await gitCommit(
        w,
        payload.message,
        approvalResourceHash,
        settings,
        req.notifyApproval === true,
      )
      if (committed.gitCommitReceipt) onGitCommitReceipt?.(committed.gitCommitReceipt)
      data = committed
      break
    }
    case 'command.list':
      ToolInputs['command.list'].parse(req.payload)
      // 只暴露本机登记命令的名称和 ID；可执行程序及固定参数仅在 Runtime 本地审批界面展示。
      data = listCommands(w).map(({ id, name }) => ({ id, name }))
      break
    case 'command.run': {
      const payload = ToolInputs['command.run'].parse(req.payload)
      const result = await runCheckedCommand(
        w,
        payload,
        approvalResourceHash,
        undefined,
        onCommandExecution,
        req.id,
        settings,
        onCommandExecutionInfo,
        req.notifyApproval === true,
      )
      // 只向调用方返回已校验的业务字段；超时优先于进程给出的退出码。
      const commandResult = ToolOutputs['command.run'].safeParse(result)
      if (!commandResult.success) throw Error('INVALID_TOOL_RESULT')
      if (result.timedOut) throw new CommandResultError('COMMAND_TIMEOUT', commandResult.data)
      if (result.exitCode === null)
        throw new CommandResultError('COMMAND_PROCESS_TERMINATED', commandResult.data)
      if (result.exitCode !== 0)
        throw new CommandResultError('COMMAND_EXIT_NONZERO', commandResult.data)
      return commandResult.data
    }
    default:
      throw Error('UNSUPPORTED_OPERATION')
  }
  // 在 RPC 返回边界按操作校验原始结果，MCP 包装复用同一份输出字段定义。
  const result = ToolOutputs[req.operation].safeParse(data)
  if (!result.success) throw Error('INVALID_TOOL_RESULT')
  return result.data
}
