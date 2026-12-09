import { commandPrefix } from '../normalize'
import { type CommandRisk, normal, risk } from '../types'

import { goActions, goTools } from './go'
import { javaActions, javaTools } from './java'
import { pythonActions, pythonTools } from './python'
import { rustActions, rustTools } from './rust'

/** 常规编译、测试和格式化；安装、发布及未识别目标不得因工具名称获得信任。 */
const actions: Readonly<Record<string, readonly string[]>> = {
  ...rustActions,
  ...goActions,
  ...pythonActions,
  ...javaActions,
  dotnet: ['build', 'test', 'format'],
}
const tools = new Set([
  ...pythonTools,
  ...goTools,
  ...rustTools,
  ...javaTools,
  'gcc',
  'g++',
  'clang',
  'clang++',
  'cmake',
  'ninja',
  'msbuild',
  'rubocop',
  'rspec',
  'phpunit',
  'phpstan',
  'phpcs',
])

/** 只匹配受支持的开发动作，不认识的选项或子命令保留审批。 */
export function nativeRisk(program: string, args: string[]): CommandRisk | undefined {
  if (!Object.hasOwn(actions, program) && !tools.has(program)) return
  if (args.length === 1 && ['--version', '--help', '-version', '-V'].includes(args[0]))
    return normal
  const goals = ['mvn', 'gradle'].includes(program)
    ? commandPrefix(
        args,
        new Set(['-f', '--file', '-p', '--project-dir', '-s', '--settings', '-I', '--init-script']),
      ).operands.filter((arg) => !arg.startsWith('-'))
    : [args[0]]
  if (
    goals.some((arg) =>
      [
        'install',
        'publish',
        'deploy',
        'upload',
        'restore',
        'add',
        'update',
        'get',
        'login',
        '--install',
      ].includes(arg),
    ) ||
    (program === 'dotnet' &&
      ['tool', 'nuget'].includes(args[0]) &&
      ['install', 'update', 'push'].includes(args[1]))
  )
    return risk('high', 'DEVELOPMENT_EXTERNAL_CHANGE', '可能安装、发布或修改外部资源')
  if (
    args.some(
      (arg) =>
        arg.startsWith('@') ||
        /^(?:--?(?:exec|toolexec|overlay|plugin|init-script|settings|project-dir|target-dir|config|manifest-path|require|load|fplugin)(?:=|$)|-Xplugin)/.test(
          arg,
        ),
    )
  )
    return risk(
      'unknown',
      'DEVELOPMENT_DYNAMIC_OPTION',
      '开发工具参数可能加载额外代码或改变执行范围',
    )
  if (
    program === 'pytest' &&
    args.some((arg) => /^(?:-p|-o|--override-ini|--pyargs)(?:=|$)/.test(arg))
  )
    return risk('unknown', 'DEVELOPMENT_DYNAMIC_OPTION', '显式加载测试插件或修改运行配置需要确认')
  if (program === 'gradle' && args.some((arg) => /^(?:-I|--init-script)/.test(arg)))
    return risk('unknown', 'DEVELOPMENT_DYNAMIC_OPTION', 'Gradle 初始化脚本可能执行额外代码')
  // Maven/Gradle 多目标调用必须全部属于已识别动作；其他工具按首个子命令识别。
  const allowed = actions[program]
  if (allowed) {
    const operands = goals
    if (['mvn', 'gradle'].includes(program)) {
      if (
        operands.length &&
        operands.every(
          (arg) =>
            allowed.includes(arg) ||
            (program === 'gradle' && /^:[\w:-]+:(?:test|build|check|assemble)$/.test(arg)),
        )
      )
        return normal
    } else if (allowed.includes(args[0])) return normal
    return risk('unknown', 'DEVELOPMENT_UNKNOWN_ACTION', '无法确认开发工具的实际子命令')
  }
  // CMake 默认配置、构建和测试之外的动作不能一律放行。
  if (
    program === 'cmake' &&
    args.some((arg) => ['-P', '-E', '--install', '--workflow'].includes(arg))
  )
    return risk('unknown', 'DEVELOPMENT_DYNAMIC_OPTION', 'CMake 特殊执行模式需要确认')
  if (program === 'ninja' && args.includes('-t'))
    return risk('unknown', 'DEVELOPMENT_DYNAMIC_OPTION', 'Ninja 工具模式需要确认')
  return normal
}
