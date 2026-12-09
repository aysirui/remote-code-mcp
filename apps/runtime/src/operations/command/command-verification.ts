import type { LocalCommand } from '../../workspace/state'

import { builtinTasks, packageManagers } from './command-registry'
import { normalizeProgram } from './risk/normalize'

/** 识别包管理器的项目验证脚本；工作区选项可以位于脚本名前。 */
function isPackageVerification(program: string, args: string[]): boolean {
  if (!packageManagers.some((manager) => manager === program)) return false

  let index = 0
  // 跳过包管理器的工作区选择选项，后续脚本参数不参与分类。
  while (index < args.length) {
    const arg = args[index]
    if (
      (program === 'pnpm' && ['-r', '--recursive', '-w', '--workspace-root'].includes(arg)) ||
      (program === 'npm' && ['--workspaces', '--include-workspace-root'].includes(arg))
    ) {
      index++
    } else if (
      (program === 'pnpm' && ['-F', '--filter', '--filter-prod'].includes(arg)) ||
      (program === 'npm' && ['-w', '--workspace'].includes(arg))
    ) {
      index += 2
    } else if (
      (program === 'pnpm' && /^--filter(?:-prod)?=.+$/.test(arg)) ||
      (program === 'npm' && /^--workspace=.+$/.test(arg))
    ) {
      index++
    } else {
      break
    }
  }
  if (program === 'yarn' && args[index] === 'workspace') index += 2
  const action = args[index]
  if (action === 'run' || (program === 'npm' && action === 'run-script'))
    return Object.hasOwn(builtinTasks, args[index + 1])
  if (program === 'npm' || program === 'bun') return action === 'test'
  return Object.hasOwn(builtinTasks, action)
}

/** 固定的程序及起始参数；程序只有验证用途时可匹配任意参数。 */
const verificationPrefixes = new Map<string, readonly (readonly string[])[]>([
  ['go', [['test'], ['vet'], ['build']]],
  ['pytest', [[]]],
  ['mypy', [[]]],
  ['ruff', [['check'], ['format']]],
  [
    'python',
    [
      ['-m', 'pytest'],
      ['-m', 'unittest'],
      ['-m', 'mypy'],
      ['-m', 'ruff', 'check'],
    ],
  ],
  [
    'uv',
    [
      ['run', 'pytest'],
      ['run', 'ruff', 'check'],
      ['run', 'mypy'],
    ],
  ],
])

/** Maven 和 Gradle 可在一次调用中执行多个目标，全部目标都需要属于验证流程。 */
const mavenVerificationGoals = new Set([
  'clean',
  'validate',
  'compile',
  'test-compile',
  'test',
  'integration-test',
  'package',
  'verify',
])
const gradleVerificationTasks = new Set([
  'clean',
  'classes',
  'testClasses',
  'test',
  'check',
  'assemble',
  'build',
])
const javaVerificationFlags = new Set([
  '-q',
  '--quiet',
  '-B',
  '--batch-mode',
  '-o',
  '--offline',
  '--no-daemon',
  '--stacktrace',
])

/** 优先使用本机登记的通知方式；内置预设只用于自动执行结果分类。 */
export function isProjectVerification({
  executable,
  args,
  failureNotification,
}: LocalCommand): boolean {
  if (failureNotification === 'quiet') return true
  if (failureNotification === 'notify') return false

  const binary = normalizeProgram(executable)
  const program = /^python3(?:\.\d+)*$/.test(binary) ? 'python' : binary
  if (['mvn', 'mvnw', 'gradle', 'gradlew'].includes(program)) {
    const maven = program === 'mvn' || program === 'mvnw'
    const allowedTasks = maven ? mavenVerificationGoals : gradleVerificationTasks
    const tasks = args
      .filter((arg) => !javaVerificationFlags.has(arg) && !/^-D[\w.-]+(?:=.*)?$/.test(arg))
      .map((arg) => (maven || !arg.startsWith(':') ? arg : arg.slice(arg.lastIndexOf(':') + 1)))
    return tasks.some((task) => task !== 'clean') && tasks.every((task) => allowedTasks.has(task))
  }
  const prefixes = verificationPrefixes.get(program)
  if (prefixes) return prefixes.some((prefix) => prefix.every((arg, index) => args[index] === arg))
  return isPackageVerification(program, args)
}
