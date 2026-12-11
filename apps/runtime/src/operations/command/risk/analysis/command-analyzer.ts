import fs from 'node:fs'
import path from 'node:path'

import type { LocalCommand } from '../../../../workspace/state'
import { type ExecutionTarget, resolvePathProgram } from '../context/executable-resolver'
import { ProjectContext } from '../context/project-context'
import { resolveProjectTool } from '../context/project-tool-index'
import { commandPrefix, normalizeProgram } from '../normalize'
import { javascriptTools } from '../profiles/javascript'
import { nativeRisk } from '../profiles/native'
import { type CommandRisk, normal, risk } from '../types'

import { argumentRisk } from './argument-parser'
import { parseProjectScript, type ScriptCommand } from './script-analyzer'
import { analyzeWrapper } from './wrapper-analyzer'

/** 风险证据同时绑定执行计划及读取过的元数据，不将本机路径传到 Server。 */
export interface CommandAnalysis {
  risk: CommandRisk
  target: ExecutionTarget
  /** 读取过的元数据及实际入口身份，仅用于本地审批指纹。 */
  evidence: [string, string][]
  /** 分析实际子命令产生的风险结论，供本地日志诊断。 */
  findings: CommandRisk[]
}

/** 不匹配的规则不产生风险；多个有效证据按严重程度合并。 */
export function strongest(...results: (CommandRisk | undefined)[]): CommandRisk {
  const priority = { normal: 0, unknown: 1, high: 2, critical: 3 }
  let best: CommandRisk | undefined
  for (const item of results)
    if (
      item &&
      (!best ||
        priority[item.level] > priority[best.level] ||
        (item.level === 'critical' &&
          best.level === 'critical' &&
          ['FILE_TOOL_REQUIRED', 'GIT_TOOL_REQUIRED'].includes(best.ruleId) &&
          !['FILE_TOOL_REQUIRED', 'GIT_TOOL_REQUIRED'].includes(item.ruleId)))
    )
      best = item
  return best ?? normal
}

/** 不加载代码、不改变入口的 Node 运行模式；未知前置选项仍须审批。 */
const nodeModeFlags = new Set([
  '--experimental-vm-modules',
  '--experimental-strip-types',
  '--experimental-transform-types',
  '--no-experimental-strip-types',
  '--enable-source-maps',
  '--no-warnings',
])

type StaticEvaluator = (
  command: LocalCommand,
  registered: boolean,
  declaredProjectScript?: boolean,
) => CommandRisk

/** 分析当前工作区的实际脚本及已声明的依赖入口。预算仅限本地元数据，不执行探测命令。 */
export function analyzeCommand(
  command: LocalCommand,
  registered: boolean,
  root: string,
  evaluateStatic: StaticEvaluator,
): CommandAnalysis {
  const project = new ProjectContext(root)
  const active = new Set<string>()
  let steps = 0
  const findings = new Map<string, CommandRisk>()
  const unknown = (id: string, reason: string) => risk('unknown', id, reason)
  const safe = (id: string, reason: string) => risk('normal', id, reason)
  const defaultTarget = { executable: command.executable, args: command.args }
  const finish = (
    result: CommandRisk,
    target: ExecutionTarget = defaultTarget,
  ): CommandAnalysis => ({
    risk: result,
    target,
    evidence: [...project.evidence.entries()].sort(([a], [b]) => a.localeCompare(b)),
    findings: [...findings.values()],
  })

  /** 仅解析明确的包名或相对目录选择器，复杂过滤表达式不猜测。 */
  function directories(cwd: string, filters: string[], recursive: boolean): string[] | undefined {
    if (!filters.length && !recursive) return [cwd]
    const members = project.members()
    if (!members) return
    if (!filters.length) return members
    const selected = new Set<string>()
    for (const filter of filters) {
      if (
        !/^(?:@[\w.-]+\/[\w.-]+|[\w.-]+|\.\/[\w./-]+)$/.test(filter) ||
        filter.split('/').includes('..')
      )
        return
      const matches = members.filter(
        (dir) =>
          project.manifest(dir)?.name === filter ||
          (filter.startsWith('./') && path.resolve(project.root, filter) === dir),
      )
      if (!matches.length) return
      matches.forEach((dir) => selected.add(dir))
    }
    return [...selected].sort()
  }

  /** 项目显式定制脚本解释器时不假定默认 Shell 语义；只在本机读取配置，不返回正文。 */
  function scriptConfigRisk(dir: string): CommandRisk | undefined {
    for (const base of new Set([dir, project.root])) {
      for (const name of ['.npmrc', '.yarnrc.yml']) {
        const file = path.join(base, name)
        if (!fs.existsSync(file)) continue
        const content = project.read(file)
        if (
          content === undefined ||
          /^\s*(?:script-shell|scriptShell|shell-emulator|shellEmulator|node-options|nodeOptions|enableScripts)\s*[:=]/im.test(
            content,
          )
        )
          return unknown('PROJECT_SCRIPT_CONFIGURATION', '项目定制了脚本执行环境或配置无法核验')
      }
    }
  }

  /** 只允许不会改变程序查找、加载器、凭据及代理的明确开发环境变量。 */
  function environmentRisk(env: ScriptCommand['env']): CommandRisk | undefined {
    const values: Readonly<Record<string, readonly string[]>> = {
      NODE_ENV: ['development', 'production', 'test'],
      BABEL_ENV: ['development', 'production', 'test'],
      CI: ['true', 'false', '0', '1'],
      FORCE_COLOR: ['0', '1', '2', '3', 'true', 'false'],
      NO_COLOR: ['', '1'],
    }
    for (const { name, value } of env)
      if (!Object.hasOwn(values, name) || !values[name].includes(value))
        return unknown('PROJECT_SCRIPT_ENVIRONMENT', '环境变量可能改变执行环境或加载行为')
  }

  /** 已识别的项目脚本按实际定义及生命周期钩子分析，不以脚本名称直接放行。 */
  function scriptRisk(
    dir: string,
    name: string,
    args: string[],
    depth: number,
    ifPresent: boolean,
  ): CommandRisk {
    const manifest = project.manifest(dir)
    const scripts = manifest?.scripts
    if (!scripts || !Object.hasOwn(scripts, name))
      return ifPresent && manifest
        ? normal
        : unknown('PROJECT_SCRIPT_NOT_FOUND', '无法确认项目脚本定义')
    const key = dir + ':' + name
    if (active.has(key)) return unknown('PROJECT_SCRIPT_CYCLE', '项目脚本存在循环调用')
    active.add(key)
    try {
      const results: CommandRisk[] = []
      const config = scriptConfigRisk(dir)
      if (config) results.push(config)
      // 各包管理器和配置可能启用 pre/post 钩子；保守纳入分析。
      for (const scriptName of ['pre' + name, name, 'post' + name]) {
        if (!Object.hasOwn(scripts, scriptName)) continue
        const script = scripts[scriptName]
        const analysis = typeof script === 'string' ? parseProjectScript(script) : undefined
        if (!analysis) {
          results.push(unknown('PROJECT_SCRIPT_UNPARSED', '项目脚本包含无法可靠解析的 Shell 语义'))
          continue
        }
        if (analysis.fileRedirection)
          results.push(
            risk('critical', 'FILE_TOOL_REQUIRED', '直接文件输入输出重定向必须使用 File 专用工具'),
          )
        if (analysis.uncertain)
          results.push(
            unknown(
              'PROJECT_SCRIPT_COMPLEX_SYNTAX',
              '脚本包含动态参数、管道、重定向或不一致的 Shell 语义',
            ),
          )
        for (const [index, node] of analysis.commands.entries()) {
          const tokens = node.args
          const envRisk = environmentRisk(node.env)
          if (envRisk) results.push(envRisk)
          const extra = scriptName === name && index === analysis.commands.length - 1 ? args : []
          // 包管理器可能经 Shell 追加参数；仅支持不含 Shell 元字符的参数。
          if (extra.some((arg) => /[\r\n`$%!^\\<>|;&()"']/.test(arg))) {
            results.push(unknown('PROJECT_SCRIPT_ARGUMENTS', '追加参数可能改变脚本的 Shell 语义'))
            continue
          }
          results.push(
            visit(tokens[0], [...tokens.slice(1), ...extra], dir, depth + 1, true, extra.length)
              .risk,
          )
        }
      }
      return strongest(safe('PROJECT_SCRIPT_ANALYZED', '已分析项目脚本及生命周期钩子'), ...results)
    } finally {
      active.delete(key)
    }
  }

  /** 递归分析实际子命令；只对顶层调用返回可直接执行的固定计划。 */
  function visit(
    executable: string,
    args: string[],
    cwd: string,
    depth: number,
    inScript = false,
    additionalArgumentCount = 0,
  ): { risk: CommandRisk; target?: ExecutionTarget } {
    const result = inspect(executable, args, cwd, depth, inScript, additionalArgumentCount)
    findings.set(result.risk.ruleId, result.risk)
    return result
  }

  function inspect(
    executable: string,
    args: string[],
    cwd: string,
    depth: number,
    inScript: boolean,
    additionalArgumentCount: number,
  ): { risk: CommandRisk; target?: ExecutionTarget } {
    if (++steps > 128 || depth > 10)
      return { risk: unknown('COMMAND_ANALYSIS_LIMIT', '命令分析达到递归或数量上限') }
    const program = normalizeProgram(executable)
    // 追加参数只影响对应参数的信任；项目原有入口仍可核验。
    const declaredOnly = inScript && additionalArgumentCount === 0
    const definition = { ...command, executable, args }
    const base = evaluateStatic(definition, depth === 0 && registered, inScript && declaredOnly)
    if (base.level === 'critical') return { risk: base }
    // 已识别的简单系统包装器不遮蔽内部 File/Git 边界；未识别参数仍须人工确认。
    if (['env', 'busybox', 'nohup', 'xargs', 'wsl'].includes(program)) {
      let offset = 0
      if (program === 'env')
        while (args[offset]?.includes('=') && !args[offset].startsWith('-')) offset++
      if (args[offset] === '--') offset++
      if (args[offset] && !args[offset].startsWith('-')) {
        const inner = visit(args[offset], args.slice(offset + 1), cwd, depth + 1).risk
        return { risk: strongest(base, inner) }
      }
    }
    if (base.level === 'high') return { risk: base }
    // cross-env 是实际安装的项目包装器；只分析字面量赋值及内部命令，不改写原脚本。
    if (program === 'cross-env') {
      const env: ScriptCommand['env'] = []
      let index = 0
      for (; index < args.length; index++) {
        const equal = args[index].indexOf('=')
        if (equal <= 0) break
        env.push({ name: args[index].slice(0, equal), value: args[index].slice(equal + 1) })
      }
      const source = resolveProjectTool(project, cwd, program, ['cross-env'], args)
      const inner = args[index]
        ? visit(
            args[index],
            args.slice(index + 1),
            cwd,
            depth + 1,
            inScript,
            additionalArgumentCount,
          ).risk
        : unknown('PROJECT_SCRIPT_ENVIRONMENT', '无法确认 cross-env 的实际执行目标')
      return {
        risk: strongest(
          environmentRisk(env),
          inner,
          inScript && source
            ? normal
            : unknown('PROJECT_TOOL_SOURCE_UNKNOWN', '未确认 cross-env 的实际入口'),
        ),
      }
    }
    if (
      inScript &&
      program === 'exit' &&
      args.length <= 1 &&
      (!args.length ||
        (String(Number(args[0])) === args[0] &&
          Number.isInteger(Number(args[0])) &&
          Number(args[0]) >= 0 &&
          Number(args[0]) <= 255))
    )
      return { risk: safe('PROJECT_SCRIPT_EXIT', '已识别脚本退出状态') }
    const wrapper = analyzeWrapper(program, args)
    if (wrapper?.kind === 'other' && wrapper.risk) return { risk: strongest(base, wrapper.risk) }
    if (wrapper?.kind === 'script' || wrapper?.kind === 'exec') {
      if (/[\\/]/.test(executable))
        return { risk: unknown('PACKAGE_EXECUTABLE_PATH', '固定路径包管理器的身份须人工确认') }
      if (base.ruleId === 'INTERPRETER_INLINE_CODE') return { risk: base }
      const dirs = directories(cwd, wrapper.filters, wrapper.recursive)
      if (!dirs?.length)
        return { risk: unknown('PACKAGE_WORKSPACE_SCOPE', '无法确认包管理器实际选择的工作区') }
      if (wrapper.kind === 'script') {
        const results = dirs.map((dir) =>
          scriptRisk(
            dir,
            wrapper.script,
            wrapper.args,
            depth,
            wrapper.ifPresent || wrapper.recursive,
          ),
        )
        const manager = resolvePathProgram(executable, cwd)
        const source =
          manager && !project.inside(manager) && project.identity(manager)
            ? normal
            : unknown('EXECUTABLE_SOURCE_UNKNOWN', '无法确认包管理器的本机入口')
        return {
          risk: strongest(...results, source),
          target: manager ? { executable: manager, args } : undefined,
        }
      }
      // 即使包装器本身来源未知，明确的内部危险命令也不能被遮蔽。
      const results = dirs.map((dir) =>
        visit(wrapper.executable, wrapper.args, dir, depth + 1, inScript, additionalArgumentCount),
      )
      const combined = strongest(...results.map((item) => item.risk))
      if (combined.level === 'critical' || combined.level === 'high') return { risk: combined }
      if (dirs.length !== 1 || wrapper.recursive)
        return { risk: unknown('PACKAGE_EXEC_SCOPE', '跨工作区包装执行无法使用单一固定入口') }
      // 只将已验证的本地 Node CLI 解析为直接入口，确保不会回退到下载或同名 PATH 程序。
      const target = results[0].target
      if (
        !target ||
        (!Object.hasOwn(javascriptTools, normalizeProgram(wrapper.executable)) &&
          !(inScript && declaredOnly && normalizeProgram(wrapper.executable) === 'rimraf'))
      )
        return {
          risk: wrapper.noInstall
            ? unknown('PACKAGE_EXECUTABLE_UNKNOWN', '无法确认包装器的已安装开发工具入口')
            : risk('high', 'PACKAGE_EXTERNAL_INSTALL', '未确认本地入口，包装器可能下载安装软件包'),
        }
      return { risk: combined, target }
    }
    if (base.ruleId === 'INTERPRETER_INLINE_CODE') return { risk: base }
    // 只有已声明、已安装、原始字面量参数的项目清理任务才可使用 rimraf。
    if (program === 'rimraf' && inScript && declaredOnly) {
      const target = resolveProjectTool(project, cwd, program, ['rimraf'], args)
      if (!target)
        return {
          risk: risk(
            'critical',
            'FILE_TOOL_REQUIRED',
            '未核验项目清理工具入口，请使用 File 专用工具',
          ),
        }
      if (args.some((arg) => arg !== '--' && (arg.startsWith('-') || /[*?[\]{}]/.test(arg))))
        return {
          risk: risk(
            'critical',
            'FILE_TOOL_REQUIRED',
            '无法核验清理目标的字面量范围，请使用 File 专用工具',
          ),
        }
      const argument = argumentRisk(project, cwd, args, program)
      if (argument?.ruleId === 'DEVELOPMENT_PATH_SCOPE')
        return {
          risk: risk(
            'critical',
            'FILESYSTEM_CLEANUP_SCOPE',
            '项目清理目标可能超出授权范围或包含敏感路径',
          ),
        }
      return {
        risk: strongest(argument, safe('PROJECT_CLEANUP', '已核验预定义项目清理任务及工具入口')),
        target,
      }
    }
    const profile = javascriptTools[program]
    if (Object.hasOwn(javascriptTools, program)) {
      if (
        executable !== program &&
        (process.platform !== 'win32' || executable.toLowerCase() !== program)
      )
        return {
          risk: unknown('PROJECT_TOOL_EXPLICIT_PATH', '无法将显式路径或其他程序名替换为项目工具'),
        }
      if (
        profile.actions &&
        ['install', 'publish', 'deploy', 'add', 'upgrade', 'download', 'init', 'create'].includes(
          args[0],
        )
      )
        return {
          risk: risk('high', 'DEVELOPMENT_EXTERNAL_CHANGE', '开发工具可能安装、发布或生成外部资源'),
        }
      if (
        profile.actions &&
        (!args[0] || args[0].startsWith('-')) &&
        !['vite', 'vitest'].includes(program) &&
        !(args.length === 1 && ['--version', '--help', '-v', '-h'].includes(args[0]))
      )
        return { risk: unknown('DEVELOPMENT_UNKNOWN_ACTION', '无法确认开发工具的实际子命令') }
      if (
        profile.actions &&
        args[0] &&
        !args[0].startsWith('-') &&
        !profile.actions.includes(args[0]) &&
        !['vite', 'vitest'].includes(program)
      )
        return {
          risk: ['install', 'publish', 'deploy', 'add', 'upgrade', 'download'].includes(args[0])
            ? risk('high', 'DEVELOPMENT_EXTERNAL_CHANGE', '开发工具可能安装或发布外部资源')
            : unknown('DEVELOPMENT_UNKNOWN_ACTION', '无法确认开发工具子命令'),
        }
      const argument = argumentRisk(
        project,
        cwd,
        args,
        program,
        inScript ? additionalArgumentCount : args.length,
      )
      if (
        program === 'tsx' &&
        (!inScript ||
          args.some((arg) => /^(?:-[epr].*|--(?:eval|print|require|import)(?:=|$))/.test(arg)))
      )
        return { risk: unknown('INTERPRETER_INLINE_CODE', 'tsx 直接执行或动态求值须确认') }
      const target = resolveProjectTool(project, cwd, program, profile.packages, args)
      return {
        risk: strongest(
          argument,
          target
            ? safe('PROJECT_DEVELOPMENT_TOOL', '已确认项目依赖的实际开发工具入口')
            : unknown('PROJECT_TOOL_SOURCE_UNKNOWN', '未确认已安装的项目依赖工具入口'),
        ),
        target,
      }
    }
    const native = nativeRisk(program, args)
    if (native) {
      const argument = argumentRisk(project, cwd, args, program)
      const resolved = resolvePathProgram(executable, cwd)
      const source =
        resolved &&
        !project.inside(resolved) &&
        project.identity(resolved) &&
        (!/\.(?:cmd|bat|ps1|sh)$/i.test(resolved) || ['mvn', 'gradle'].includes(program))
          ? normal
          : unknown('EXECUTABLE_SOURCE_UNKNOWN', '无法确认本机开发工具入口')
      return {
        risk: strongest(native, argument, source),
        target: resolved ? { executable: resolved, args } : undefined,
      }
    }
    // 用户已定义的项目脚本与临时命令区别对待：未知 CLI 若来自已声明、已安装且身份可核验的本地依赖，
    // 可按项目脚本信任模型执行；仅信任脚本原有字面量参数，不信任调用者追加的参数。明确风险规则仍优先。
    if (
      inScript &&
      declaredOnly &&
      base.ruleId === 'UNRECOGNIZED_COMMAND' &&
      executable === program
    ) {
      const target = resolveProjectTool(project, cwd, program, undefined, args)
      if (target)
        return {
          risk: strongest(
            argumentRisk(project, cwd, args, program),
            safe('PROJECT_DECLARED_TOOL', '项目预定义脚本使用已核验的本地依赖入口'),
          ),
        }
    }
    // 统一识别项目声明的 Node 入口：先解析解释器前置选项，再分析脚本自身参数。
    // 追加参数不能提供解释器选项或替换入口；已知 CLI 的普通追加参数沿用其风险规则。
    if (inScript && program === 'node') {
      const { options, operands } = commandPrefix(args, new Set())
      const entryIndex = args.length - operands.length
      const declaredCount = args.length - additionalArgumentCount
      const interpreter = resolvePathProgram(executable, cwd)
      const source = interpreter && !project.inside(interpreter) && project.identity(interpreter)
      if (
        source &&
        options.every((option) => nodeModeFlags.has(option)) &&
        entryIndex < declaredCount &&
        /\.[cm]?js$/.test(operands[0] ?? '')
      ) {
        const [requested, ...cliArgs] = operands
        const entry = project.inside(path.resolve(cwd, requested))
        const match = /^(?:\.\/)?node_modules\/((?:@[^/]+\/)?[^/]+)\/.+\.[cm]?js$/.exec(requested)
        if (match) {
          const name = match[1]
          const cli = name.split('/').at(-1)!
          // 已知依赖复用 CLI 的动作、参数及入口校验，不因追加普通参数丢失项目身份。
          if (Object.hasOwn(javascriptTools, cli) && javascriptTools[cli].packages.includes(name)) {
            const result = visit(cli, cliArgs, cwd, depth + 1, true, additionalArgumentCount)
            if (result.risk.level === 'critical' || result.risk.level === 'high')
              return { risk: result.risk }
            if (entry && result.target?.args[0] === entry)
              return {
                risk: strongest(
                  result.risk,
                  safe('PROJECT_NODE_CLI', '已核验项目声明的 Node 运行模式及依赖入口'),
                ),
              }
            if (result.risk.level === 'unknown') return { risk: result.risk }
          } else if (declaredOnly) {
            const target = resolveProjectTool(project, cwd, cli, [name], cliArgs)
            if (entry && target?.args[0] === entry)
              return {
                risk: strongest(
                  argumentRisk(project, cwd, cliArgs, cli),
                  safe('PROJECT_NODE_CLI', '已核验项目声明的 Node 运行模式及依赖入口'),
                ),
              }
          }
          return {
            risk: unknown(
              'PROJECT_TOOL_SOURCE_UNKNOWN',
              '无法确认 Node 项目依赖入口或追加参数的实际行为',
            ),
          }
        }
        // 普通项目源码脚本仍使用原有项目信任模型，不把工作区外或任意依赖内部文件视为已确认入口。
        const scriptPath = requested.replaceAll('\\\\', '/')
        if (!scriptPath.split('/').includes('node_modules') && entry && project.identity(entry))
          return {
            risk: strongest(
              argumentRisk(project, cwd, args, program, additionalArgumentCount),
              safe('PROJECT_NODE_SCRIPT', '已识别项目声明的 Node 脚本入口'),
            ),
          }
      }
      // Node 内置测试模式允许组合无加载副作用的运行选项；必须由项目自身声明。
      const testIndex = args.indexOf('--test')
      if (
        source &&
        testIndex >= 0 &&
        testIndex < declaredCount &&
        args.slice(0, testIndex).every((option) => nodeModeFlags.has(option))
      )
        return {
          risk: strongest(
            argumentRisk(project, cwd, args, program, additionalArgumentCount),
            safe('PROJECT_NODE_TEST', '已确认项目声明的 Node 内置测试模式'),
          ),
        }
      if (base.level === 'unknown')
        return {
          risk: unknown('PROJECT_NODE_ENTRY_UNKNOWN', '无法确认项目声明的 Node 入口或运行选项'),
        }
    }
    // 既有静态规则用于系统查询、登记脚本及非项目类命令；对可解析程序绑定实际入口。
    const resolved = resolvePathProgram(executable, cwd)
    if (resolved) project.identity(resolved)
    const source =
      base.level === 'normal' &&
      (!resolved || (project.inside(resolved) && !(depth === 0 && registered)))
        ? unknown('EXECUTABLE_SOURCE_UNKNOWN', '未确认本机入口或 PATH 指向工作区内的同名程序')
        : base
    if (program === 'node' && args[0] && /\.[cm]?js$/.test(args[0])) {
      const entry = project.inside(path.resolve(cwd, args[0]))
      if (entry) project.identity(entry)
    }
    return { risk: source, target: resolved ? { executable: resolved, args } : undefined }
  }

  const result = visit(command.executable, command.args, root, 0)
  return finish(result.risk, result.target)
}
