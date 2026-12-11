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

/** 仅处理明确的风险参数和路径，不穷举所有合法选项。项目自身配置仍遵循可信项目模型。 */
export function argumentRisk(
  project: ProjectContext,
  cwd: string,
  args: string[],
  program: string,
): CommandRisk | undefined {
  let scalars: Set<number>
  try {
    scalars = scalarArguments(program, args)
  } catch {
    return risk('unknown', 'DEVELOPMENT_ARGUMENT_PARSE', '无法确认开发工具参数结构')
  }
  for (const [index, arg] of args.entries()) {
    if (scalars.has(index)) continue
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
