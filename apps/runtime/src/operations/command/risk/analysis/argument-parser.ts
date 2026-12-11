import path from 'node:path'
import { parseArgs } from 'node:util'

import { isSensitive } from '../../../../workspace/filesystem/path-safety'
import type { ProjectContext } from '../context/project-context'
import { type CommandRisk, risk } from '../types'

/** 使用 Node 官方 argv 解析器识别已知标量参数；未知选项仍按原始参数执行风险检查。
 * 不对所有 CLI 强行套用同一种参数语义，也不改变传给程序的参数数组。
 */
function scalarArguments(program: string, args: string[]): Set<number> {
  const indexes = new Set<number>()
  if (!['tsc', 'vue-tsc'].includes(program)) return indexes
  const booleanOptions = new Set([
    'pretty',
    'noEmit',
    'skipLibCheck',
    'strict',
    'incremental',
    'declaration',
    'sourceMap',
    'noEmitOnError',
    'allowJs',
    'checkJs',
    'emitDeclarationOnly',
    'noUnusedLocals',
    'noUnusedParameters',
    'isolatedModules',
  ])
  const { tokens } = parseArgs({ args, strict: false, allowPositionals: true, tokens: true })
  for (const token of tokens) {
    if (
      token.kind !== 'option' ||
      !token.rawName.startsWith('--') ||
      !booleanOptions.has(token.name)
    )
      continue
    if (token.inlineValue && ['true', 'false'].includes(token.value ?? '')) indexes.add(token.index)
    else if (!token.inlineValue && ['true', 'false'].includes(args[token.index + 1]))
      indexes.add(token.index + 1)
  }
  return indexes
}

/** 调用者覆盖 Jest 的代码加载及执行配置需要确认；项目声明的配置仍按既有项目模型检查路径。 */
const jestExecutionOptions = new Set([
  'config',
  'env',
  'runner',
  'testrunner',
  'testenvironment',
  'setupfiles',
  'setupfilesafterenv',
  'globalsetup',
  'globalteardown',
  'reporters',
  'resolver',
  'transform',
  'testsequencer',
  'snapshotserializers',
  'projects',
  'preset',
  'watchplugins',
  'filter',
  'testresultsprocessor',
  'modulenamemapper',
  'modulepaths',
  'moduledirectories',
  'rootdir',
  'testenvironmentoptions',
])

/** 仅处理明确的风险参数和路径，不穷举所有合法选项。
 * additionalArgumentCount 表示调用者追加的参数数量，不影响已核验的项目入口。
 */
export function argumentRisk(
  project: ProjectContext,
  cwd: string,
  args: string[],
  program: string,
  additionalArgumentCount = 0,
): CommandRisk | undefined {
  let scalars: Set<number>
  try {
    scalars = scalarArguments(program, args)
  } catch {
    return risk('unknown', 'DEVELOPMENT_ARGUMENT_PARSE', '无法确认开发工具参数结构')
  }
  for (const [index, arg] of args.entries()) {
    if (scalars.has(index)) continue
    if (index >= args.length - additionalArgumentCount) {
      const option = arg.split('=', 1)[0]
      const name = option.replace(/^--/, '').replaceAll('-', '').toLowerCase()
      if (
        (program === 'jest' &&
          (option === '-c' || (option.startsWith('--') && jestExecutionOptions.has(name)))) ||
        (program === 'node' && option === '--test-reporter')
      )
        return risk(
          'unknown',
          'DEVELOPMENT_EXECUTION_OVERRIDE',
          '追加参数可能改变测试配置或加载额外代码',
        )
    }
    if (
      arg.startsWith('@') ||
      /^(?:--?(?:require|import|loader|experimental-loader|preload|plugin|plugins|rulesdir|resolve-plugins-relative-to|init-script|exec|toolexec|overlay|fplugin)(?:=|$)|-Xplugin)/.test(
        arg,
      )
    )
      return risk('unknown', 'DEVELOPMENT_DYNAMIC_OPTION', '参数可能动态加载外部代码或改变执行器')
    // 识别 --option=value 和常见编译器紧凑路径选项。
    const value =
      arg.startsWith('-') && arg.includes('=')
        ? arg.slice(arg.indexOf('=') + 1)
        : /^-[ILo].+/.test(arg)
          ? arg.slice(2)
          : arg
    if (value.startsWith('-')) continue
    if (
      value.split(/[\\/]/).some((part) => part === '..' || isSensitive(part)) ||
      path.isAbsolute(value) ||
      path.win32.isAbsolute(value) ||
      /^[a-z]:/i.test(value)
    )
      return risk('unknown', 'DEVELOPMENT_PATH_SCOPE', '参数可能访问工作区外或敏感路径')
    // 对相对路径及 glob 的固定前缀检查已存在祖先；记录显式配置或输入文件的实际标识。
    const prefix = value.split(/[*?[]/)[0]
    if (!prefix) continue
    const target = path.resolve(cwd, prefix)
    if (!project.safePath(target))
      return risk('unknown', 'DEVELOPMENT_PATH_SCOPE', '无法确认参数路径的实际范围')
    const actual = project.inside(target)
    if (actual) project.identity(actual)
  }
}
