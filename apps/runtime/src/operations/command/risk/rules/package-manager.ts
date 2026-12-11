import { commandPrefix } from '../normalize'
import { type CommandRiskContext, type CommandRiskRule, risk } from '../types'

/** 支持提取明确子命令的包管理器集合。 */
const managers = new Set(['npm', 'pnpm', 'yarn', 'bun'])
/** 已知需要独立参数值的前置选项，避免将选项值误判为操作名称。 */
const valueOptions = new Set([
  '--filter',
  '--filter-prod',
  '-F',
  '--dir',
  '-C',
  '--cwd',
  '--prefix',
  '--workspace',
  '-w',
  '--userconfig',
  '--globalconfig',
  '--registry',
  '--config',
  '--config-file',
])

/** 仅提取明确的包管理器动作；不解释工作区选择器或项目脚本定义。 */
function operands(program: string, args: string[]): string[] {
  const rest = commandPrefix(args, valueOptions).operands
  return program === 'yarn' && rest[0] === 'workspace' ? rest.slice(2) : rest
}

/** 提取有限的显式包装器子命令，供 File/Git 边界及硬性禁止规则检查，不保证覆盖所有包装语义。 */
export function explicitChild({ program, args }: CommandRiskContext): string[] | undefined {
  let child: string[] = []
  if (program === 'npx' || program === 'bunx') {
    child = args.slice()
    while (['--no', '--no-install', '--yes', '-y', '--'].includes(child[0])) child.shift()
  } else if (managers.has(program)) {
    const [action, ...rest] = operands(program, args)
    if (action === 'exec' || action === 'dlx' || action === 'x') {
      child = rest
      while (['--no', '--no-install', '--yes', '-y', '--'].includes(child[0])) child.shift()
    }
  } else if (['env', 'busybox', 'nohup', 'xargs', 'wsl'].includes(program)) {
    child = args.slice()
    if (program === 'env')
      while (child[0]?.includes('=') && !child[0].startsWith('-')) child.shift()
    if (child[0] === '--') child.shift()
  }
  return child[0] && !child[0].startsWith('-') ? child : undefined
}

/** 只对明确的外部执行、发布和配置变更强制审批；安装依赖按用户授权处理。 */
export const evaluatePackageManagerRisk: CommandRiskRule = ({ program, args }) => {
  if (program === 'npx' || program === 'bunx') {
    // 明确禁止下载的执行请求不因使用包装器而额外审批。
    const prefix = commandPrefix(args, valueOptions).options
    if (
      !prefix.some((arg) => arg === '--no-install' || (program === 'npx' && arg === '--no')) &&
      !prefix.includes('--help') &&
      !prefix.includes('--version')
    )
      return risk('high', 'PACKAGE_EXTERNAL_INSTALL', '外部执行器可能下载并执行软件包')
    return
  }
  if (!managers.has(program)) return
  const [action, ...rest] = operands(program, args)
  if (['publish', 'unpublish', 'deprecate'].includes(action))
    return risk('high', 'PACKAGE_PUBLICATION', '将修改远程软件包或发布状态')
  if (
    action === 'config' &&
    ['set', 'delete', 'unset', 'edit', 'add', 'remove'].includes(
      commandPrefix(rest, valueOptions).operands[0],
    )
  )
    return risk('high', 'PACKAGE_CONFIG_MUTATION', '可能修改包管理器配置')
  if (
    ['dlx', 'x'].includes(action) ||
    (program === 'npm' && action === 'exec' && !['--no', '--no-install'].includes(rest[0]))
  )
    return risk('high', 'PACKAGE_EXTERNAL_INSTALL', '可能下载并执行外部软件包')
}
