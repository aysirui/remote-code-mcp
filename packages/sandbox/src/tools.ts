import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { resolveAdapter } from './adapters'
import { absolutePath, contains } from './policy'

/** 工具名称用于展示，path 才是授权对象。default 表示可纳入新建默认策略的共享只读规则。 */
export interface ToolPathCandidate {
  path: string
  names: string[]
  default: boolean
}

interface ToolProfile {
  names: readonly string[]
  /** 相对安装根目录的标志文件/目录，不运行发现的程序。 */
  markers: readonly (readonly string[])[]
  homes?: readonly string[]
}

// 通用开发工具目录配置独立于项目结构及原生隔离后端。
// 每组 markers 中的路径必须全部存在，多个组之间为或关系。
const profiles: readonly ToolProfile[] = [
  {
    names: ['node', 'npm', 'npx', 'corepack', 'pnpm', 'yarn'],
    homes: ['PNPM_HOME'],
    markers: [
      ['node.exe', 'node_modules/npm'],
      ['bin/node', 'lib/node_modules/npm'],
      ['node.exe', 'npm.cmd'],
    ],
  },
  {
    names: ['git'],
    markers: [
      ['cmd/git.exe', 'usr/bin/sh.exe'],
      ['bin/git', 'libexec/git-core'],
      ['bin/git', 'lib/git-core'],
    ],
  },
  {
    names: ['java', 'javac', 'jar', 'javadoc', 'jshell'],
    homes: ['JAVA_HOME', 'JDK_HOME'],
    markers: [
      ['release', 'lib/modules'],
      ['release', 'jre/lib'],
      ['release', 'lib/rt.jar'],
    ],
  },
  {
    names: ['python', 'python2', 'python3', 'pip', 'pip3', 'py'],
    homes: ['PYTHONHOME'],
    markers: [
      ['python.exe', 'Lib/os.py'],
      ['bin/python3', 'lib/python3'],
    ],
  },
  {
    names: ['mvn', 'mvnDebug'],
    homes: ['MAVEN_HOME', 'M2_HOME'],
    markers: [
      ['bin/mvn', 'boot', 'lib'],
      ['bin/mvn.cmd', 'boot', 'lib'],
    ],
  },
  {
    names: ['gradle'],
    homes: ['GRADLE_HOME'],
    markers: [
      ['bin/gradle', 'lib'],
      ['bin/gradle.bat', 'lib'],
    ],
  },
  {
    names: ['go', 'gofmt'],
    homes: ['GOROOT'],
    markers: [['src/runtime', 'pkg/tool', 'bin']],
  },
  {
    names: ['rustc', 'cargo', 'rustfmt', 'clippy-driver'],
    markers: [['lib/rustlib', 'bin']],
  },
  {
    names: ['dotnet'],
    homes: ['DOTNET_ROOT'],
    markers: [['sdk', 'host/fxr', 'shared']],
  },
  {
    names: [
      'gcc',
      'g++',
      'clang',
      'clang++',
      'cc',
      'c++',
      'cmake',
      'ninja',
      'make',
      'gmake',
      'msbuild',
      'cl',
      'ruby',
      'gem',
      'bundle',
      'php',
      'composer',
      'perl',
      'swift',
      'kotlinc',
      'kotlin',
      'deno',
      'bun',
      'uv',
      'uvx',
      'ruff',
      'poetry',
    ],
    markers: [],
  },
]

const windows = process.platform === 'win32'
const same = (a: string, b: string) => contains(a, b) && contains(b, a)
const keyOf = (value: string) => (windows ? value.toLowerCase() : value)
const extensions = new Set(['.exe', '.com', '.bat', '.cmd'])
function commandName(name: string) {
  const base =
    windows && extensions.has(path.extname(name).toLowerCase())
      ? path.basename(name, path.extname(name))
      : name
  return /^(python|pip)\d+(?:\.\d+)*$/i.test(base) ? base.replace(/\d.*/, '') : base
}

function profileFor(name: string) {
  const command = commandName(name).toLowerCase()
  return profiles.find((profile) => profile.names.some((item) => item.toLowerCase() === command))
}

async function markerExists(root: string, marker: string) {
  const real = await fs.realpath(path.join(root, marker)).catch(() => undefined)
  return Boolean(real && contains(root, real))
}

/** 只识别已存在的真实工具文件，兼容 Unix 执行位及 Windows 常用程序/脚本扩展名。 */
async function executable(value: string): Promise<string | undefined> {
  if (windows && !extensions.has(path.extname(value).toLowerCase())) return
  try {
    const real = await fs.realpath(value)
    const stat = await fs.stat(real)
    if (!stat.isFile() || stat.size === 0) return
    if (!windows) await fs.access(real, 1)
    return real
  } catch {
    return
  }
}

function environmentValue(name: string): string | undefined {
  if (!windows) return process.env[name]
  return Object.entries(process.env).find(([key]) => key.toUpperCase() === name)?.[1]
}

/** 查找已知工具的独立安装树；无法确认时只返回单个工具文件，不扩大到通用 bin 或用户目录。 */
async function installationPath(
  real: string,
  profile: ToolProfile,
  acceptable: (value: string) => boolean,
): Promise<string> {
  let current = path.dirname(real)
  for (let depth = 0; depth < 4; depth++) {
    if (!acceptable(current)) break
    const pythonVersion = /^python(\d+\.\d+)(?:\.exe)?$/i.exec(path.basename(real))?.[1]
    const groups =
      pythonVersion && profile.names.includes('python')
        ? [...profile.markers, [path.join('lib', 'python' + pythonVersion, 'os.py')]]
        : profile.markers
    for (const markers of groups) {
      if (
        (await Promise.all(markers.map((marker) => markerExists(current, marker)))).every(Boolean)
      )
        return current
    }
    const parent = path.dirname(current)
    if (same(parent, current)) break
    current = parent
  }
  return real
}

interface DiscoveryOptions {
  /** 本地管理端的受保护路径，不允许自动建议或授权。 */
  protectedPaths?: readonly string[]
  /** 仅查找常用工具，用于默认配置生成，不遍历其他可执行文件。 */
  defaultsOnly?: boolean
}

/** 只缓存 PATH 目录中的候选文件名。目录变化时立即更新，真实路径和授权范围始终重新检查。 */
const directoryNames = new Map<string, { mtime: number; names: string[] }>()
/** 同一安装目录在连续运行多条命令时复用目录清单，不缓存文件权限和链接目标。 */
async function candidateNames(dir: string) {
  const stat = await fs.stat(dir).catch(() => undefined)
  if (!stat?.isDirectory()) return []
  const cached = directoryNames.get(dir)
  if (cached?.mtime === stat.mtimeMs) return cached.names
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => undefined)
  if (!entries) return []
  const names = entries
    .filter((item) => item.isFile() || item.isSymbolicLink())
    .map((item) => item.name)
  if (directoryNames.size >= 128) directoryNames.clear()
  directoryNames.set(dir, { mtime: stat.mtimeMs, names })
  return names
}

/** 工具发现不读取项目清单、不运行外部程序、不修改文件。
 * 常用工具的独立安装树可生成默认共享只读规则；未知工具仅供用户选择。
 */
export async function discoverToolPaths(
  cwd: string,
  options: DiscoveryOptions = {},
): Promise<ToolPathCandidate[]> {
  const root = await fs.realpath(absolutePath(cwd))
  const baseline = [...(await resolveAdapter().systemReadPaths())]
  if (windows && process.env.SystemRoot) {
    const system = await fs.realpath(process.env.SystemRoot).catch(() => undefined)
    if (system) baseline.push(system)
  }
  const protectedPaths = (options.protectedPaths ?? []).map(absolutePath)
  const canonicalProtected = await Promise.all(
    protectedPaths.map((value) => fs.realpath(value).catch(() => value)),
  )
  const home = await fs.realpath(os.homedir()).catch(() => os.homedir())
  const temp = await fs.realpath(os.tmpdir()).catch(() => os.tmpdir())
  const blocked = [root, ...baseline, ...protectedPaths, ...canonicalProtected]
  // 通用安装前缀本身不能作为某个开发工具的独立授权目录。
  const broadRoots = windows
    ? ['PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMDATA']
        .map(environmentValue)
        .filter((value): value is string => Boolean(value))
    : ['/usr', '/usr/local', '/opt', '/var', '/home', '/Users', '/Volumes', '/mnt', '/media']
  const broad = await Promise.all(broadRoots.map((value) => fs.realpath(value).catch(() => value)))
  const acceptable = (value: string) => {
    try {
      absolutePath(value)
    } catch {
      return false
    }
    return (
      value !== path.parse(value).root &&
      !contains(value, home) &&
      !same(value, temp) &&
      !broad.some((base) => same(base, value)) &&
      !blocked.some((base) => contains(base, value) || contains(value, base))
    )
  }
  const directories = new Set(
    (environmentValue('PATH') ?? '')
      .split(path.delimiter)
      .filter((value) => path.isAbsolute(value)),
  )
  // 仅把明确的 SDK 环境变量作为查找线索，仍须找到真实程序并验证安装标志。
  for (const profile of profiles) {
    for (const name of profile.homes ?? []) {
      const home = environmentValue(name)
      if (!home || !path.isAbsolute(home)) continue
      directories.add(path.join(home, 'bin'))
      directories.add(home)
    }
  }
  const candidates = new Map<string, ToolPathCandidate>()
  const seen = new Set<string>()
  const add = (resource: string, name: string, isDefault: boolean) => {
    const key = keyOf(resource)
    const previous = candidates.get(key)
    if (previous) {
      if (!previous.names.includes(name)) previous.names.push(name)
      previous.default ||= isDefault
    } else candidates.set(key, { path: resource, names: [name], default: isDefault })
  }
  for (const dir of directories) {
    const realDir = await fs.realpath(dir).catch(() => undefined)
    if (!realDir || seen.has(keyOf(realDir))) continue
    // 系统 bin 内的软链接也可能指向独立安装树；仅检查常用名称，不授权系统目录。
    const systemDirectory = baseline.some((base) => contains(base, realDir))
    if (!acceptable(realDir) && !systemDirectory) continue
    seen.add(keyOf(realDir))
    for (const name of await candidateNames(realDir)) {
      const profile = profileFor(name)
      if (!profile && (options.defaultsOnly || systemDirectory)) continue
      const real = await executable(path.join(realDir, name))
      if (!real || !acceptable(real)) continue
      const resource = profile ? await installationPath(real, profile, acceptable) : real
      // 无法确认安装树时，包括包装脚本在内仅授权精确文件，不授予整个目录。
      const isDefault = Boolean(profile)
      if (!options.defaultsOnly || isDefault) add(resource, name, isDefault)
    }
  }
  // 同一安装树内多个工具合并为一条规则，保留工具名称以供界面搜索。
  const ordered = [...candidates.values()].sort(
    (a, b) => Number(b.default) - Number(a.default) || a.path.length - b.path.length,
  )
  const result: ToolPathCandidate[] = []
  for (const item of ordered) {
    const parent = result.find(
      (candidate) => candidate.default && contains(candidate.path, item.path),
    )
    if (parent) parent.names = [...new Set([...parent.names, ...item.names])]
    else result.push(item)
  }
  return result
    .map((item) => ({ ...item, names: item.names.sort((a, b) => a.localeCompare(b)) }))
    .sort(
      (a, b) =>
        Number(b.default) - Number(a.default) ||
        a.names[0].localeCompare(b.names[0]) ||
        a.path.localeCompare(b.path),
    )
}
