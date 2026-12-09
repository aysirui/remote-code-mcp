import { type CommandRisk, risk } from '../types'

/** 包管理器的可解析执行范围及实际动作。 */
export type PackageAction =
  | {
      kind: 'script'
      script: string
      args: string[]
      filters: string[]
      recursive: boolean
      ifPresent: boolean
    }
  | {
      kind: 'exec'
      executable: string
      args: string[]
      noInstall: boolean
      filters: string[]
      recursive: boolean
    }
  | { kind: 'other'; risk?: CommandRisk }

/** 仅识别已明确支持的包装形式；不猜测未知前置参数的语义。 */
export function analyzeWrapper(program: string, args: string[]): PackageAction | undefined {
  if (!['pnpm', 'npm', 'yarn', 'bun', 'npx', 'bunx'].includes(program)) return
  const uncertain = (reason: string): PackageAction => ({
    kind: 'other',
    risk: risk('unknown', 'PACKAGE_GLOBAL_OPTIONS', reason),
  })
  if (program === 'bunx')
    return {
      kind: 'other',
      risk: risk('high', 'PACKAGE_EXTERNAL_INSTALL', '可能下载并执行外部软件包'),
    }
  if (program === 'npx') {
    const noInstall = ['--no', '--no-install'].includes(args[0])
    const rest = args.slice(noInstall ? 1 : 0)
    if (rest[0] === '--') rest.shift()
    if (!rest[0] || rest[0].startsWith('-')) return uncertain('无法确认 npx 的实际执行目标')
    return {
      kind: 'exec',
      executable: rest[0],
      args: rest.slice(1),
      noInstall,
      filters: [],
      recursive: false,
    }
  }
  if (args.length === 1 && ['--version', '-v', '--help'].includes(args[0])) return { kind: 'other' }
  const filters: string[] = []
  let recursive = false
  let ifPresent = false
  let index = 0
  for (; index < args.length && args[index].startsWith('-'); index++) {
    const arg = args[index]
    if (
      (program === 'pnpm' && ['--filter', '-F'].includes(arg)) ||
      (program === 'npm' && ['--workspace', '-w'].includes(arg))
    ) {
      const value = args[++index]
      if (!value || value.startsWith('-')) return uncertain('缺少工作区选择器')
      filters.push(value)
    } else if (program === 'pnpm' && arg.startsWith('--filter=')) filters.push(arg.slice(9))
    else if (program === 'npm' && arg.startsWith('--workspace=')) filters.push(arg.slice(12))
    else if (program === 'pnpm' && ['-r', '--recursive', '--sort'].includes(arg))
      recursive ||= arg !== '--sort'
    else if (arg === '--if-present' && ['pnpm', 'npm'].includes(program)) ifPresent = true
    else return uncertain('包管理器参数可能改变执行目录、配置或执行方式')
  }
  let action = args[index++]
  if (program === 'yarn' && action === 'workspace') {
    const filter = args[index++]
    if (!filter) return uncertain('缺少 Yarn 工作区名称')
    filters.push(filter)
    action = args[index++]
  }
  if (!action) return { kind: 'other' }
  if (['dlx', 'x'].includes(action))
    return {
      kind: 'other',
      risk: risk('high', 'PACKAGE_EXTERNAL_INSTALL', '可能临时下载安装并执行软件包'),
    }
  if (action === 'exec') {
    let noInstall = program === 'pnpm' || program === 'yarn'
    if (program === 'npm' && ['--no', '--no-install'].includes(args[index])) {
      noInstall = true
      index++
    }
    if (args[index] === '--') index++
    const executable = args[index++]
    if (!executable || executable.startsWith('-'))
      return uncertain('无法确认包装命令的实际执行目标')
    return { kind: 'exec', executable, args: args.slice(index), noInstall, filters, recursive }
  }
  if (['run', 'run-script'].includes(action)) {
    while (args[index] === '--if-present') {
      ifPresent = true
      index++
    }
    const script = args[index++]
    if (!script || script.startsWith('-')) return uncertain('无法确认项目脚本名称')
    return { kind: 'script', script, args: args.slice(index), filters, recursive, ifPresent }
  }
  // 原生命令优先，不允许同名 scripts 掩盖安装、配置、发布等操作。
  if (
    [
      'install',
      'i',
      'add',
      'update',
      'upgrade',
      'remove',
      'uninstall',
      'ci',
      'publish',
      'unpublish',
      'deprecate',
      'config',
      'init',
      'link',
      'unlink',
      'set',
      'pack',
      'fetch',
      'import',
      'rebuild',
      'prune',
      'store',
      'audit',
      'login',
      'logout',
      'setup',
      'env',
      'self-update',
      'patch',
      'patch-commit',
      'deploy',
      'exec',
    ].includes(action)
  )
    return { kind: 'other' }
  if (
    program === 'pnpm' ||
    program === 'yarn' ||
    (program === 'npm' && ['test', 'start', 'stop', 'restart'].includes(action))
  )
    return {
      kind: 'script',
      script: action,
      args: args.slice(index),
      filters,
      recursive,
      ifPresent,
    }
  return { kind: 'other' }
}
