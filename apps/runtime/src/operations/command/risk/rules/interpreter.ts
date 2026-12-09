import path from 'node:path'

import { commandPrefix } from '../normalize'
import { type CommandRiskRule, normal, risk } from '../types'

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

/** 识别动态执行、预加载及本机登记的普通解释器脚本。 */
export const evaluateInterpreterRisk: CommandRiskRule = ({ program, args, registered }) => {
  if (isDynamicInterpreter(program, args))
    return risk(
      'unknown',
      'INTERPRETER_INLINE_CODE',
      program === 'bun'
        ? '动态执行或预加载代码无法完整静态评估'
        : '动态执行或预加载代码无法完整静态评估，须人工确认',
    )
  if (program === 'node' && args.length === 2 && ['--check', '-c'].includes(args[0])) return normal
  // 本机显式登记的普通脚本仍视为可信项目任务；动态执行规则优先。
  if (
    registered &&
    /^(?:node|python(?:3(?:\.\d+)*)?w?)$/.test(program) &&
    /\.(?:[cm]?js|py)$/.test(args[0] ?? '') &&
    !path.posix.isAbsolute(args[0]) &&
    !path.win32.isAbsolute(args[0]) &&
    !args[0].split(/[\\/]/).includes('..')
  )
    return normal
}
