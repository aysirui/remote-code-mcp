import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const maxConfigBytes = 128 * 1024

/** 安全错误只携带规则名称及安全化的配置项，不包含配置值或本机路径。 */
export class GitSafetyError extends Error {
  constructor(
    code: string,
    readonly reason: string,
    readonly options: string[],
  ) {
    super(code)
  }
}

/** 配置子节可包含 URL、账号或其他敏感信息；仅保留节名及选项名。 */
export function displayConfigKey(key: string) {
  const parts = key.split('.')
  const safe = (value: string) => (/^[a-z0-9-]{1,60}$/i.test(value) ? value : '[隐藏]')
  if (parts.length < 2) return '[未知配置项]'
  return [safe(parts[0]), ...(parts.length > 2 ? ['*'] : []), safe(parts.at(-1)!)].join('.')
}

/** 仅允许已审查的普通配置和执行器确实覆盖的配置；未知执行能力继续默认拒绝。 */
export function safeConfigKey(key: string) {
  return /^(?:core\.(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|symlinks|autocrlf|longpaths|safecrlf|precomposeunicode|quotepath|editor|eol|hookspath|fsmonitor|attributesfile|excludesfile|untrackedcache)|user\.(?:name|email|signingkey)|remote\.[\w.-]+\.(?:url|fetch|pushurl|tagopt)|branch\..+\.(?:remote|merge|description|vscode-merge-base|rebase)|extensions\.objectformat|(?:commit|tag)\.gpgsign|pull\.(?:rebase|ff)|push\.(?:default|autosetupremote)|fetch\.prune|init\.defaultbranch|gui\.wmstate|color\.(?:ui|branch|diff|status)|diff\.(?:algorithm|external|trustexitcode)|merge\.conflictstyle)$/i.test(
    key,
  )
}

/** 只读取单一仓库配置的键名，不展开 include，也不返回配置值。 */
export async function inspectGitConfiguration(root: string, env: NodeJS.ProcessEnv) {
  const filename = path.join(root, '.git', 'config')
  const stat = await fs.lstat(filename)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1)
    throw new GitSafetyError('GIT_UNSAFE_REPOSITORY', '仓库配置不是独立的普通文件', ['.git/config'])
  if (stat.size > maxConfigBytes)
    throw new GitSafetyError('GIT_UNSAFE_CONFIGURATION', '仓库配置超过安全读取上限（128 KiB）', [
      '.git/config',
    ])
  const bytes = await fs.readFile(filename)
  if (bytes.length > maxConfigBytes)
    throw new GitSafetyError('GIT_UNSAFE_CONFIGURATION', '仓库配置超过安全读取上限（128 KiB）', [
      '.git/config',
    ])
  const { stdout } = await exec(
    'git',
    ['config', '--file', filename, '--no-includes', '--name-only', '-z', '--list'],
    { cwd: root, env, timeout: 5000, maxBuffer: maxConfigBytes },
  )
  const keys = stdout.split('\0').filter(Boolean)
  if (!(await fs.readFile(filename)).equals(bytes)) throw Error('GIT_STATE_CHANGED_DURING_APPROVAL')
  return { bytes, keys }
}

/** Git 执行入口统一使用该规则；诊断入口可查看拦截项但不执行仓库操作。 */
export async function validateGitConfiguration(root: string, env: NodeJS.ProcessEnv) {
  const { bytes, keys } = await inspectGitConfiguration(root, env)
  const blocked = keys.filter((key) => !safeConfigKey(key))
  if (blocked.length) {
    const filters = blocked.some((key) => /^filter\./i.test(key))
    const options = [...new Set(blocked.map(displayConfigKey))]
    const reason = filters
      ? '仓库配置包含可能执行外部程序的过滤器或其他未经审查的配置'
      : '仓库存在未经过安全审查或可能引入外部执行的配置'
    throw new GitSafetyError(
      filters ? 'GIT_FILTERS_NOT_ALLOWED' : 'GIT_UNSAFE_CONFIGURATION',
      reason + (options.length > 12 ? `（共 ${options.length} 项，展示前 12 项）` : ''),
      options.slice(0, 12),
    )
  }
  return bytes
}
