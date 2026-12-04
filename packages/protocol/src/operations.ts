/**
 * Runtime 允许执行的操作白名单。
 * Git、文件和受限命令是三个独立工具域；Git 操作不得通过 command.run 间接执行。
 */
export const Operations = [
  'file.list',
  'file.stat',
  'file.read',
  'file.search',
  'file.write',
  'file.mkdir',
  'file.move',
  'file.delete',
  'git.status',
  'git.log',
  'git.diff',
  'git.add',
  'git.commit',
  'command.list',
  'command.run',
] as const

/** 平台和本地 Runtime 之间共享的操作名称。 */
export type Operation = (typeof Operations)[number]

/** 每项操作仅归属一个权限类别；命令清单与执行使用同一策略。 */
export const operationPolicyKey = {
  'file.list': 'fileRead',
  'file.stat': 'fileRead',
  'file.read': 'fileRead',
  'file.search': 'fileRead',
  'file.write': 'fileWrite',
  'file.mkdir': 'fileWrite',
  'file.move': 'fileWrite',
  'file.delete': 'fileWrite',
  'git.status': 'gitRead',
  'git.log': 'gitRead',
  'git.diff': 'gitRead',
  'git.add': 'gitWrite',
  'git.commit': 'gitWrite',
  'command.list': 'command',
  'command.run': 'command',
} as const satisfies Record<Operation, keyof import('./workspace').WorkspacePolicies>
