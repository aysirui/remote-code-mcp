import { commandPrefix } from '../normalize'
import { type CommandRisk, type CommandRiskRule, normal, risk } from '../types'

const packageManagerOptions = new Set([
  '--filter',
  '--filter-prod',
  '-F',
  '--dir',
  '-C',
  '--cwd',
  '--prefix',
  '--workspace',
  '--userconfig',
  '--globalconfig',
  '--registry',
  '--config',
  '--config-file',
])
const npmOptions = new Set([...packageManagerOptions, '-w'])

/** 按实际子命令判断外部执行、发布及配置写入。项目脚本名称和脚本参数按原样处理。 */
function packageRisk(program: string, args: string[], registered: boolean): CommandRisk {
  const valueOptions = program === 'npm' ? npmOptions : packageManagerOptions
  const { options, operands } = commandPrefix(args, valueOptions)
  const [command] = operands
  if (
    options.some(
      (arg) =>
        !/^(?:--filter(?:-prod)?(?:=.*)?|-F|-r|--recursive|-w|--workspace(?:=.*)?|--workspaces|--include-workspace-root|--workspace-root)$/.test(
          arg,
        ),
    )
  )
    return risk('unknown', 'PACKAGE_GLOBAL_OPTIONS', '包管理器前置参数可能改变执行范围或配置')
  if (command === 'config') {
    const [action] = commandPrefix(operands.slice(1), valueOptions).operands
    if (['get', 'list', 'ls'].includes(action)) return normal
    return risk('high', 'PACKAGE_CONFIG_MUTATION', '可能修改包管理器配置')
  }
  if (['publish', 'unpublish', 'deprecate'].includes(command))
    return risk('high', 'PACKAGE_PUBLICATION', '将修改远程软件包或发布状态')
  if (['exec', 'dlx', 'x'].includes(command))
    return risk(
      'unknown',
      'PACKAGE_EXECUTION',
      '执行依赖工具，无法确认实际程序来源、插件行为或是否安装外部依赖',
    )
  if (['install', 'i', 'add', 'update', 'upgrade', 'remove', 'uninstall', 'ci'].includes(command))
    return risk('high', 'PACKAGE_DEPENDENCY_CHANGE', '可能安装或更新依赖并执行生命周期脚本')
  const script = ['run', 'run-script'].includes(command) ? operands[1] : command
  const projectTask =
    [
      'test',
      'start',
      'dev',
      'build',
      'lint',
      'typecheck',
      'check',
      'format',
      'format:check',
      'lint:fix',
    ].includes(script) || /^(?:test|lint|format|build|typecheck|check):[\w:-]+$/.test(script ?? '')
  if (projectTask || (registered && ['run', 'run-script'].includes(command) && operands[1]))
    return normal
  if (program === 'yarn' && command === 'workspace' && operands[1])
    return packageRisk(program, operands.slice(2), registered)
  return risk('unknown', 'PACKAGE_UNKNOWN_ACTION', '无法确定包管理器子命令的执行行为')
}

/** 按包管理器实际操作分类；临时依赖执行不因登记而自动放行。 */
export const evaluatePackageManagerRisk: CommandRiskRule = ({ program, args, registered }) => {
  if (/^(?:npx|bunx)$/.test(program))
    return risk('unknown', 'EXTERNAL_EXECUTION', '无法静态确认动态执行器或外部工具的实际行为')
  if (!/^(?:npm|pnpm|yarn|bun)$/.test(program)) return
  if (args.length === 1 && ['--version', '-v', '--help'].includes(args[0])) return normal
  return packageRisk(program, args, registered)
}
