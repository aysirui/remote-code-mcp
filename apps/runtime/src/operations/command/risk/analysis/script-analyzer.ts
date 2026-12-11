import { type Argument, type CommandChain, type CommandLine, parseShell } from '@yarnpkg/parsers'

/** 从第三方语法树提取的可静态确认命令；不执行 Shell，也不对变量求值。 */
export interface ScriptCommand {
  args: string[]
  /** 字面量环境变量赋值，是否允许由 RCM 业务策略决定。 */
  env: { name: string; value: string }[]
}

/** 复杂节点仍保留可识别的子命令，不能用解析不完整掩盖已识别的危险动作。 */
export interface ScriptAnalysis {
  commands: ScriptCommand[]
  uncertain: boolean
  /** 语法树明确识别的文件输入或输出重定向。 */
  fileRedirection?: true
}

/** Yarn 便携 Shell 语法不是 CMD 或完整 POSIX Shell；只放行语义一致的子集。
 * 这些字符检查是解释器兼容性边界，不用于自行分词或推断命令结构。
 */
function compatibleSyntax(script: string, platform: NodeJS.Platform): boolean {
  if ([...script].some((char) => ['\r', '\n', '\0', '`', '~', '#', '{', '}'].includes(char)))
    return false
  if (
    platform === 'win32' &&
    [...script].some((char) => ['%', '!', '^', '\\', "'", ';'].includes(char))
  )
    return false
  return true
}

/** 由解析库识别引号、连接符、命令、参数和动态节点；RCM 仅选择可静态评估的语法子集。 */
export function parseProjectScript(
  script: string,
  platform = process.platform,
): ScriptAnalysis | undefined {
  if (script.length > 4096 || !compatibleSyntax(script, platform)) return
  try {
    const tree = parseShell(script)
    const result: ScriptAnalysis = { commands: [], uncertain: false }
    let count = 0
    function literal(argument: Argument): string | undefined {
      if (
        argument.type !== 'argument' ||
        argument.segments.some((segment) => segment.type !== 'text')
      )
        return
      return argument.segments
        .map((segment) => (segment.type === 'text' ? segment.text : ''))
        .join('')
    }
    function chain(node: CommandChain) {
      if (++count > 32) throw Error('SCRIPT_ANALYSIS_LIMIT')
      if (node.type !== 'command') {
        result.uncertain = true
      } else {
        const args: string[] = []
        let dynamic = false
        if (
          node.args.some(
            (arg) =>
              arg.type === 'redirection' &&
              ['<', '>', '>>', '<>', '&>', '&>>'].includes(arg.subtype),
          )
        )
          result.fileRedirection = true
        for (const argument of node.args) {
          if (argument.type === 'redirection') {
            // 重定向具有独立文件副作用，不能按普通工具参数自动放行。
            result.uncertain = true
            continue
          }
          const value = literal(argument)
          if (value === undefined) {
            dynamic = true
            break
          }
          args.push(value)
        }
        const env: ScriptCommand['env'] = []
        for (const assignment of node.envs) {
          const value = assignment.args.length ? literal(assignment.args[0]) : ''
          if (value === undefined) result.uncertain = true
          else env.push({ name: assignment.name, value })
        }
        if (platform === 'win32' && node.envs.length) result.uncertain = true
        if (dynamic || !args[0] || args.length > 32) result.uncertain = true
        // 即便后续参数动态，也保留已识别的命令用于硬性边界判断。
        if (args[0]) result.commands.push({ args, env })
      }
      if (node.then) {
        // 管道具有独立的输入输出及进程语义；先完整分析两侧，再保守审批。
        result.uncertain = true
        chain(node.then.chain)
      }
    }
    function line(node: CommandLine) {
      chain(node.chain)
      if (node.then) line(node.then.line)
    }
    for (const item of tree) {
      if (item.type === '&') result.uncertain = true
      line(item.command)
    }
    return result.commands.length ? result : undefined
  } catch {
    // 解析错误或超出预算绝不执行脚本探测语义。
    return
  }
}
