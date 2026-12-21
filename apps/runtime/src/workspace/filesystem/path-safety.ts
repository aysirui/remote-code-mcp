import { execFile } from 'node:child_process'
import type { Stats } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import { dataDir, type LocalWorkspace } from '../state'

/** 远程文件与 Git 工具共用的敏感名称规则，避免不同读取入口出现过滤差异。 */
export const SENSITIVE_NAMES = [
  '.git',
  '.remote-code-mcp',
  '.netrc',
  '_netrc',
  '.pypirc',
  '.ssh',
  '.npmrc',
  '.env',
  '.git-credentials',
  '.gitconfig',
  'id_rsa',
  'id_ed25519',
  'credentials.json',
  'node_modules',
  '.pnpm',
  '.aws',
  '.azure',
  '.gcloud',
  '.kube',
  '.config',
  '.docker',
  '.gnupg',
  '.password-store',
  'secrets',
  'secret',
  'certs',
  'authorized_keys',
  'known_hosts',
  '.ds_store',
  'thumbs.db',
] as const

/** 禁止远程读取的证书、密钥和密钥库扩展名。 */
export const SENSITIVE_EXTENSIONS = [
  'pem',
  'key',
  'p12',
  'pfx',
  'jks',
  'keystore',
  'kdb',
  'p8',
  'crt',
  'cer',
] as const

const forbidden = new Set<string>(SENSITIVE_NAMES)
const sensitiveExtensionPattern = new RegExp('\\.(' + SENSITIVE_EXTENSIONS.join('|') + ')$', 'i')

/** 公开 .env 示例模板允许访问，真实环境配置及其他敏感名称仍然禁止。 */
export const isSensitive = (name: string) => {
  const n = name.toLowerCase()
  return (
    forbidden.has(n) ||
    // 同目录临时文件可能仍在接收上传，所有远程文件及 Git 入口均须屏蔽。
    /^\.rcm-[0-9a-f-]{36}\.tmp$/.test(n) ||
    (n.startsWith('.env.') && !n.endsWith('.example')) ||
    sensitiveExtensionPattern.test(n)
  )
}

/** 保留命中片段供本机诊断，错误消息仍是稳定的公开错误码。 */
export function assertNoSensitiveSegment(target: string, segments: string[]) {
  const matchedSegment = segments.find(isSensitive)
  if (matchedSegment !== undefined)
    throw Object.assign(Error('SENSITIVE_PATH_DENIED'), {
      path: target,
      rule: 'sensitive-path-segment',
      matchedSegment,
    })
}

/** 路径语法级 Hard Deny：在审批前调用，禁止路径穿越、ADS、设备名和控制字符。 */
export function assertSafeRelativePath(requested: string, allowRoot = false) {
  if (
    typeof requested !== 'string' ||
    !requested ||
    requested.includes('\0') ||
    requested.includes('\\') ||
    path.isAbsolute(requested) ||
    path.win32.isAbsolute(requested) ||
    requested.includes(':') ||
    /[<>"|?*]/.test(requested) ||
    [...requested].some((character) => character.charCodeAt(0) < 32)
  )
    throw Error('HARD_DENY_INVALID_PATH')

  if (requested === '.' && allowRoot) return
  const segments = requested.split('/')
  assertNoSensitiveSegment(requested, segments)
  if (
    segments.some(
      (segment) =>
        !segment ||
        segment === '.' ||
        segment === '..' ||
        /[. ]$/.test(segment) ||
        /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i.test(segment),
    )
  )
    throw Error('HARD_DENY_PATH_SEGMENT')
}

const inside = (root: string, item: string) => item === root || item.startsWith(root + path.sep)

/** 同时保护 Runtime 数据的配置路径与真实路径。整体移动的目录树也不能包含数据目录。 */
export async function assertNotRuntimeData(
  ...targets: (
    | string
    | {
        /** 不逐项检查的目录树根路径，禁止与 Runtime 数据目录相互包含。 */
        tree: string
      }
  )[]
) {
  const normalize = (value: string) =>
    process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value)
  const configured = normalize(dataDir)
  let actual = configured
  try {
    actual = normalize(await fs.realpath(dataDir))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  for (const target of targets) {
    const item = normalize(typeof target === 'string' ? target : target.tree)
    if (inside(configured, item) || inside(actual, item))
      throw Object.assign(Error('HARD_DENY_RUNTIME_DATA'), {
        path: item,
        rule: 'runtime-data-boundary',
      })
    if (typeof target !== 'string' && (inside(item, configured) || inside(item, actual)))
      throw Error('HARD_DENY_RUNTIME_DATA')
  }
}

/**
 * 校验硬链接的完整关联范围。优先使用 Windows 的只读枚举接口；
 * 其他情况仅在授权工作区内按 inode 查找关联名，设定时间和访问数量预算，
 * 不读取正文、不跟随目录链接、不扫描整个磁盘。数量无法核实则拒绝。
 * node_modules/.pnpm 仅允许作为同一文件的已验证关联路径，不开放直接访问。
 */
export async function assertSafeHardlinks(
  w: Pick<LocalWorkspace, 'root'>,
  target: string,
  stat: Stats,
) {
  if (!stat.isFile() || stat.nlink === 1) return
  const denied = () =>
    Object.assign(Error('HARD_DENY_HARDLINK'), { path: target, rule: 'hardlink-identity-boundary' })
  if (stat.nlink < 2) throw denied()
  const normalize = (value: string) => (process.platform === 'win32' ? value.toLowerCase() : value)
  const aliasNameAllowed = (name: string) =>
    !isSensitive(name) || ['node_modules', '.pnpm'].includes(name.toLowerCase())
  try {
    const root = await fs.realpath(w.root)
    const identity = await fs.lstat(target, { bigint: true })
    if (
      !identity.isFile() ||
      Number(identity.dev) !== stat.dev ||
      Number(identity.ino) !== stat.ino ||
      Number(identity.nlink) !== stat.nlink
    )
      throw denied()
    const checked = new Set<string>()
    /** 对所有关联名独立验证路径、敏感资源及精确文件标识。 */
    async function verify(alias: string) {
      if (!inside(normalize(root), normalize(alias))) throw denied()
      const relative = path.relative(root, alias)
      if (!relative || !relative.split(path.sep).every(aliasNameAllowed)) throw denied()
      await assertNotRuntimeData(alias)
      const actual = await fs.realpath(alias)
      if (normalize(actual) !== normalize(alias)) throw denied()
      const info = await fs.lstat(alias, { bigint: true })
      if (
        !info.isFile() ||
        info.dev !== identity.dev ||
        info.ino !== identity.ino ||
        info.nlink !== identity.nlink
      )
        throw denied()
      // 同一目录的挂载别名不能重复计为不同硬链接。
      const parent = await fs.stat(path.dirname(alias), { bigint: true })
      checked.add(`${parent.dev}:${parent.ino}:${normalize(path.basename(alias))}`)
    }
    await verify(target)

    // 现代 Windows 可直接枚举 NTFS 同卷关联名。若接口不支持或编码无法解析，
    // 降级为工作区内有界的元数据查找，而不是要求提升系统权限。
    if (process.platform === 'win32' && process.env.SystemRoot) {
      const volume = path.parse(root).root
      if (/^[a-z]:\\$/i.test(volume)) {
        let names: string[] | undefined
        try {
          const { stdout } = await promisify(execFile)(
            path.join(process.env.SystemRoot, 'System32', 'fsutil.exe'),
            ['hardlink', 'list', target],
            { windowsHide: true, timeout: 2000, maxBuffer: 256 * 1024, encoding: 'buffer' },
          )
          const text = stdout.includes(0) ? stdout.toString('utf16le') : stdout.toString('utf8')
          const entries = [
            ...new Set(
              text
                .replace(/^\uFEFF/, '')
                .split(/\r?\n/)
                .filter(Boolean),
            ),
          ]
          if (
            entries.length === stat.nlink &&
            entries.every((name) => /^\\[^\\]/.test(name) && !name.includes('\uFFFD'))
          )
            names = entries
        } catch {
          // 系统枚举不可用时继续使用可移植的工作区内核验。
        }
        if (names) {
          for (const name of names) await verify(path.resolve(volume, '.' + name))
        }
      }
    }
    if (checked.size !== stat.nlink) {
      const deadline = Date.now() + 2000
      let visited = 0
      // 先检查源文件所在目录，再检查根目录和依赖注入位置。扫描上限只影响硬链接核验。
      const directories = [path.dirname(target), root]
      const seen = new Set<string>()
      while (directories.length && checked.size < stat.nlink) {
        const directory = directories.shift()!
        const key = normalize(directory)
        if (seen.has(key)) continue
        seen.add(key)
        if (Date.now() >= deadline || visited >= 20000) throw denied()
        if (normalize(await fs.realpath(directory)) !== key) continue
        await assertNotRuntimeData(directory)
        const entries = await fs.opendir(directory)
        for await (const entry of entries) {
          if (++visited > 20000 || Date.now() >= deadline) throw denied()
          if (!aliasNameAllowed(entry.name) || entry.isSymbolicLink()) continue
          const alias = path.join(directory, entry.name)
          if (entry.isDirectory()) {
            directories.push(alias)
            continue
          }
          if (!entry.isFile()) continue
          const info = await fs.lstat(alias, { bigint: true })
          if (info.dev === identity.dev && info.ino === identity.ino) {
            await verify(alias)
            if (checked.size === stat.nlink) break
          }
        }
      }
    }
    const current = await fs.lstat(target, { bigint: true })
    if (
      checked.size !== stat.nlink ||
      current.dev !== identity.dev ||
      current.ino !== identity.ino ||
      current.nlink !== identity.nlink ||
      current.ctimeNs !== identity.ctimeNs
    )
      throw denied()
  } catch {
    // 不返回系统异常或关联绝对路径；未确认全部关联名时保持原有安全边界。
    throw denied()
  }
}

/**
 * 校验授权根目录本身，不涉及文件存在状态、内容读取或具体操作策略。
 * 授权保存的是规范化路径，根目录或其祖先被替换为链接时不得重新解释授权边界。
 */
export async function assertWorkspaceRoot(w: Pick<LocalWorkspace, 'root'>) {
  const root = await fs.realpath(w.root)
  const normalize = (value: string) => (process.platform === 'win32' ? value.toLowerCase() : value)
  if (normalize(root) !== normalize(path.resolve(w.root)))
    throw Error('HARD_DENY_WORKSPACE_ROOT_CHANGED')
  const stat = await fs.lstat(w.root)
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw Error('HARD_DENY_SYMLINK')
  assertNoSensitiveSegment(root, root.split(path.sep))
  await assertNotRuntimeData(root)
  return root
}

/**
 * 检查路径边界与当前可见的路径组件，只获取元数据。
 * 缺失路径是正常状态，不是安全异常。stat 缺失表示目标不存在，
 * parentExists 表示直接父目录是否存在；missingError 保留原始 IO 错误供必须存在的操作记录本地日志。
 * 由业务决定是否允许缺失、文件类型及硬链接。
 * 该检查不是 OS 沙箱，无法消除外部进程并发替换路径的竞态。
 */
export async function inspectWorkspacePath(w: Pick<LocalWorkspace, 'root'>, requested: string) {
  assertSafeRelativePath(requested, true)
  const root = await assertWorkspaceRoot(w)
  const target = path.resolve(root, requested)
  if (!inside(root, target)) throw Error('HARD_DENY_OUTSIDE_WORKSPACE')
  const parts = path.relative(root, target).split(path.sep).filter(Boolean)
  let current = root
  let stat: Stats | undefined = await fs.lstat(root)
  let existingParts = 0
  let missingError: NodeJS.ErrnoException | undefined
  for (const [index, part] of parts.entries()) {
    const next = path.join(current, part)
    const item = await fs.lstat(next).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      missingError = error
      return undefined
    })
    if (!item) {
      stat = undefined
      break
    }
    if (item.isSymbolicLink())
      throw Object.assign(Error('HARD_DENY_SYMLINK'), { path: next, rule: 'symlink-component' })
    if (index < parts.length - 1 && !item.isDirectory()) throw Error('NOT_DIRECTORY')
    current = next
    stat = item
    existingParts++
  }
  // 核对实际路径及缺失后缀，覆盖 Windows 路径别名和自定义 Runtime 数据目录。
  const actual = await fs.realpath(current)
  const normalize = (value: string) => (process.platform === 'win32' ? value.toLowerCase() : value)
  if (!inside(normalize(root), normalize(actual))) throw Error('HARD_DENY_SYMLINK_ESCAPE')
  const actualTarget = path.join(actual, ...parts.slice(existingParts))
  assertNoSensitiveSegment(actualTarget, path.relative(root, actualTarget).split(path.sep))
  await assertNotRuntimeData(target, actualTarget)
  return { path: target, stat, parentExists: existingParts >= parts.length - 1, missingError }
}

/** 已存在的路径用于元数据、目录查询等；不读取正文，也不扫描硬链接。 */
export async function resolveExistingPath(w: Pick<LocalWorkspace, 'root'>, requested: string) {
  const item = await inspectWorkspacePath(w, requested)
  if (!item.stat) throw item.missingError ?? Error('FILE_NOT_FOUND')
  return item.path
}

/** 内容访问增加硬链接关联校验；文件类型、大小及具体 IO 由调用方处理。 */
export async function resolveContentPath(w: Pick<LocalWorkspace, 'root'>, requested: string) {
  const item = await inspectWorkspacePath(w, requested)
  if (!item.stat) throw item.missingError ?? Error('FILE_NOT_FOUND')
  await assertSafeHardlinks(w, item.path, item.stat)
  return item.path
}

/** 文件写入允许末端缺失，但必须存在父目录，且不能覆盖目录、链接或特殊文件。 */
export async function resolveWriteTarget(w: Pick<LocalWorkspace, 'root'>, requested: string) {
  assertSafeRelativePath(requested)
  const item = await inspectWorkspacePath(w, requested)
  if (!item.parentExists) throw item.missingError ?? Error('FILE_NOT_FOUND')
  if (item.stat) {
    if (!item.stat.isFile()) throw Error('NOT_REGULAR_FILE')
    await assertSafeHardlinks(w, item.path, item.stat)
  }
  return item.path
}
