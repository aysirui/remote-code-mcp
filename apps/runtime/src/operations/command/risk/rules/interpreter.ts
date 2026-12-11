import { commandPrefix } from '../normalize'
import { type CommandRiskRule, risk } from '../types'

// 以下集合只描述需要消费参数值的解释器前置选项，不代表这些选项已经过安全验证。
const nodeOptions = new Set([
  '--conditions',
  '-C',
  '--input-type',
  '--test-name-pattern',
  '--test-skip-pattern',
  '--test-reporter',
  '--test-reporter-destination',
  '--env-file',
  '--env-file-if-exists',
])
const pythonOptions = new Set(['-W', '-X', '--check-hash-based-pycs'])
const denoOptions = new Set(['--config', '-c', '--import-map', '--lock'])
const scriptOptions = new Set(['-I', '-d', '--include'])

/** 识别解释器自身的动态执行选项；脚本后的参数由脚本解释。 */
function isDynamicInterpreter(program: string, args: string[]): boolean {
  if (program === 'node' || program === 'bun') {
    const { options, operands } = commandPrefix(args, nodeOptions)
    return (
      (program === 'bun' && operands[0] === 'eval') ||
      options.some((arg) =>
        /^(?:-[epr].*|--(?:eval|print|require|import|preload|loader|experimental-loader)(?:=.*)?)$/.test(
          arg,
        ),
      )
    )
  }
  if (/^python(?:3(?:\.\d+)*)?w?$/.test(program)) {
    return commandPrefix(args, pythonOptions).options.some((arg) =>
      /^-[bBdEiIOPqRsSuvx]*c/.test(arg),
    )
  }
  if (program === 'deno') return commandPrefix(args, denoOptions).operands[0] === 'eval'
  const { options } = commandPrefix(args, scriptOptions)
  return options.some((arg) => {
    if (program === 'ruby') return /^-[er]/.test(arg)
    if (program === 'perl') return /^-[eEMm]/.test(arg)
    if (program === 'php') return /^-[rBREF]/.test(arg)
    return program === 'lua' && /^-[el]/.test(arg)
  })
}

/** 仅识别解释器明确的求值和预加载选项；普通项目脚本按授权执行。 */
export const evaluateInterpreterRisk: CommandRiskRule = ({ program, args }) => {
  if (isDynamicInterpreter(program, args))
    return risk('high', 'INTERPRETER_INLINE_CODE', '直接动态执行或预加载代码须人工确认')
}
