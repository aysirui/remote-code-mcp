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
  if (segments.some(isSensitive)) throw Error('SENSITIVE_PATH_DENIED')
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

/** 同时保护数据目录的配置路径与真实路径，覆盖自定义目录和目录别名。 */
export async function assertNotRuntimeData(...targets: string[]) {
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
    const item = normalize(target)
    if (inside(configured, item) || inside(actual, item)) throw Error('HARD_DENY_RUNTIME_DATA')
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
  const denied = () => Error('HARD_DENY_HARDLINK')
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
 * 校验工作区内的相对路径及当前可见的符号链接。
 * 重要：该校验并非 OS 级沙箱；无法单独消除父目录被并发替换的竞态风险。
 * Runtime 仍应以最小操作系统权限运行。
 */
export async function resolveSafe(
  w: Pick<LocalWorkspace, 'root'>,
  requested: string,
  mayCreate = false,
  access: 'content' | 'metadata' = 'content',
) {
  assertSafeRelativePath(requested, true)
  const root = await fs.realpath(w.root)
  const normalizeRoot = (value: string) =>
    process.platform === 'win32' ? value.toLowerCase() : value
  // 授权时已保存规范化路径；祖先目录被替换为链接时不能重新解释授权边界。
  if (normalizeRoot(root) !== normalizeRoot(path.resolve(w.root)))
    throw Error('HARD_DENY_WORKSPACE_ROOT_CHANGED')
  const rootStat = await fs.lstat(w.root)
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw Error('HARD_DENY_SYMLINK')
  if (root.split(path.sep).some(isSensitive)) throw Error('SENSITIVE_PATH_DENIED')
  const target = path.resolve(root, requested)
  // 同一次解析只计算一次 Runtime 数据目录边界，避免逐路径重复 realpath。
  await assertNotRuntimeData(root, target)
  if (!inside(root, target)) throw Error('HARD_DENY_OUTSIDE_WORKSPACE')

  // 检查每一级现存路径组件，拒绝符号链接与非目录父级。
  let current = root
  const parts = path.relative(root, target).split(path.sep).filter(Boolean)
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part)
    try {
      const stat = await fs.lstat(current)
      if (stat.isSymbolicLink()) throw Error('HARD_DENY_SYMLINK')
      if (access === 'content' && stat.isFile()) await assertSafeHardlinks(w, current, stat)
      if (index < parts.length - 1 && !stat.isDirectory()) throw Error('NOT_DIRECTORY')
      if (index === parts.length - 1 && mayCreate && !stat.isFile()) throw Error('NOT_REGULAR_FILE')
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code === 'ENOENT' &&
        mayCreate &&
        index === parts.length - 1
      )
        break
      throw error
    }
  }
  const checked =
    target === root ? root : await fs.realpath(mayCreate ? path.dirname(target) : target)
  if (!inside(root, checked)) throw Error('HARD_DENY_SYMLINK_ESCAPE')
  if (checked !== root && checked !== target) await assertNotRuntimeData(checked)
  if (path.relative(root, checked).split(path.sep).some(isSensitive))
    throw Error('SENSITIVE_PATH_DENIED')
  return target
}
