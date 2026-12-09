import { type CommandRiskRule, normal, risk } from '../types'

/** 已知开发工具和版本查询场景；不把该分类视为对实际代码的安全证明。 */
export const evaluateDevelopmentRisk: CommandRiskRule = ({ program, args }) => {
  // 只认可具体的查询和既有开发场景；任意未知可执行程序默认要求审批。
  if (
    args.length === 1 &&
    ['--version', '--help'].includes(args[0]) &&
    /^(?:node|python(?:3(?:\.\d+)*)?w?|deno|ruby|perl|php|lua|curl|go|pytest|mypy|ruff|uv|mvn|gradle|eslint|tsc|vue-tsc|prettier)$/.test(
      program,
    )
  )
    return normal

  if (
    program === 'go' &&
    ['test', 'vet', 'build'].includes(args[0]) &&
    !args.some((arg) => /^-(?:exec|toolexec|overlay)(?:=|$)/.test(arg))
  )
    return normal
  if (
    ['pytest', 'mypy'].includes(program) ||
    (program === 'ruff' && ['check', 'format'].includes(args[0]))
  )
    return normal
  if (
    /^python(?:3(?:\.\d+)*)?$/.test(program) &&
    args[0] === '-m' &&
    ['pytest', 'unittest', 'mypy', 'ruff'].includes(args[1])
  )
    return normal
  if (program === 'uv' && args[0] === 'run' && ['pytest', 'ruff', 'mypy'].includes(args[1]))
    return risk('unknown', 'EXTERNAL_EXECUTION', 'uv run 可能同步环境并运行依赖工具')
}
