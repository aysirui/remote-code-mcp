import { type GitOperation, isGitOperation } from '@rcm/protocol'

/** 可能覆盖工作树、删除引用或修改远端的 Git 操作，即使完全允许也须人工确认。 */
const approvalRequiredGitOperations: ReadonlySet<GitOperation> = new Set([
  'git.switch',
  'git.restore',
  'git.pull',
  'git.push',
])

/** Git 高影响操作必须人工确认，其他操作继续使用工作区策略。 */
export function gitRequiresApproval(operation: string) {
  return isGitOperation(operation) && approvalRequiredGitOperations.has(operation)
}
