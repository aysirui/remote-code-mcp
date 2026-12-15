import type { BigIntStats } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'

import { SandboxError } from '../../errors'
import { absolutePath, contains } from '../../policy'
import type { SandboxPolicy } from '../../types'

/** MXC Linux 固定基础只读挂载必须由调用方明确授权，不能作为隐式用户资源授权。 */
export async function systemReadPaths(): Promise<string[]> {
  if (process.platform === 'win32') return []
  if (process.platform !== 'linux' && process.platform !== 'darwin') return []
  const roots = [
    '/bin',
    '/sbin',
    '/usr/bin',
    '/usr/sbin',
    '/usr/lib',
    '/usr/libexec',
    '/usr/share',
    '/etc',
  ]
  if (process.platform === 'linux') {
    for (const dir of await fs.readdir('/')) if (dir.startsWith('lib')) roots.push('/' + dir)
    for (const dir of await fs.readdir('/usr')) if (dir.startsWith('lib')) roots.push('/usr/' + dir)
  } else {
    roots.push(
      '/System',
      '/Library',
      '/private/etc',
      '/private/var/db/timezone',
      '/private/var/db/dyld',
      '/private/var/select',
    )
  }
  const paths: string[] = []
  for (const root of roots) {
    try {
      paths.push(await fs.realpath(root))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return [...new Set(paths)]
}

/** 路径的最具体规则。共享例外不会覆盖更具体的普通只读或拒绝规则。 */
function ruleAt(value: string, rules: SandboxPolicy['filesystem']['rules']) {
  return rules
    .filter((rule) => contains(rule.path, value))
    .sort((a, b) => b.path.length - a.path.length)[0]
}

function identity(stat: { dev: bigint; ino: bigint }) {
  return String(stat.dev) + ':' + String(stat.ino)
}

/** 有界并发扫描，不跟随链接；不设置按文件总数拒绝大型项目的硬限制。 */
async function walk(
  root: string,
  visit: (entry: string, stat: BigIntStats) => Promise<boolean>,
  skipRegularFile: (entry: string) => boolean = () => false,
) {
  const pending = [root]
  while (pending.length) {
    const batch = pending.splice(-32)
    const children = await Promise.all(
      batch.map(async (entry) => {
        const stat = await fs.lstat(entry, { bigint: true })
        if ((await visit(entry, stat)) && stat.isDirectory() && !stat.isSymbolicLink())
          return (await fs.readdir(entry, { withFileTypes: true })).flatMap((child) => {
            const target = path.join(entry, child.name)
            return child.isFile() && skipRegularFile(target) ? [] : [target]
          })
        return []
      }),
    )
    for (const entries of children) pending.push(...entries)
  }
}

/** 同卷显式拒绝目录中的多链接文件身份；共享例外不得暴露这些对象。
 * 跨卷不能创建硬链接，无须遍历；不读取文件内容或跟随目录链接。
 */
async function deniedIdentities(device: bigint, rules: SandboxPolicy['filesystem']['rules']) {
  const denied = new Set<string>()
  for (const rule of rules) {
    if (rule.access !== 'deny') continue
    const rootStat = await fs.lstat(rule.path, { bigint: true })
    if (rootStat.dev !== device) continue
    await walk(rule.path, async (_entry, stat) => {
      if (stat.isSymbolicLink() || stat.dev !== device) return false
      if (stat.isFile() && stat.nlink > 1n) denied.add(identity(stat))
      return true
    })
  }
  return denied
}

/** Windows 残留的目录联接可能指向尚不存在的路径。仅在 ENOENT 时检查
 * 原始链接目标及最近的真实祖先，不把无法验证的链接一律视为安全。
 */
async function resolveWindowsLinkTarget(entry: string, root: string): Promise<string> {
  try {
    return await fs.realpath(entry)
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause
  }

  const link = await fs.readlink(entry)
  // 不折叠链接目标中的 ..：它在重解析点之后可能改变实际访问边界。
  if (link.split(/[\\/]/).includes('..')) throw Error('链接目标包含无法安全解析的父路径段')
  const target = absolutePath(path.isAbsolute(link) ? link : path.join(path.dirname(entry), link))
  if (!contains(root, target)) throw Error('链接目标位于授权目录之外')
  // lstat 能识别自身不存在目标的重解析点；不能跳过这种中间链接。
  let ancestor = target
  while (contains(root, ancestor)) {
    try {
      await fs.lstat(ancestor)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      if (ancestor === root) throw error
      ancestor = path.dirname(ancestor)
      continue
    }
    const real = await fs.realpath(ancestor)
    if (!contains(ancestor, real) || !contains(real, ancestor))
      throw Error('链接目标的祖先存在重解析路径')
    return target
  }
  throw Error('无法确认链接目标的真实祖先')
}

/** 仅接受固定本地挂载，拒绝可能把受限 inode 通过第二路径暴露的挂载拓扑。 */
export async function assertLocalGrant(
  root: string,
  rules: SandboxPolicy['filesystem']['rules'],
): Promise<void> {
  if (process.platform === 'linux') {
    const mounts = (await fs.readFile('/proc/self/mountinfo', 'utf8'))
      .trim()
      .split('\n')
      .map((line) => {
        const [head, tail] = line.split(' - ')
        const fields = head.split(' ')
        const decode = (s: string) =>
          s.replace(/\\([0-7]{3})/g, (_match, code: string) =>
            String.fromCharCode(parseInt(code, 8)),
          )
        return {
          device: fields[2],
          source: decode(fields[3]),
          target: decode(fields[4]),
          fs: tail.split(' ')[0],
        }
      })
    const mount = mounts
      .filter((item) => contains(item.target, root))
      .sort((a, b) => b.target.length - a.target.length)[0]
    if (
      !mount ||
      !['ext4', 'xfs', 'btrfs'].includes(mount.fs) ||
      mount.source !== '/' ||
      mounts.some(
        (item) => item !== mount && (contains(root, item.target) || item.device === mount.device),
      )
    )
      throw new SandboxError(
        'SANDBOX_UNSUPPORTED_POLICY',
        '授权路径位于网络、复用或嵌套挂载，无法证明路径隔离',
      )
  }
  await assertLocalAliases(root, rules)
}

/** 校验文件对象别名，与原生挂载能力检测分离，便于跨平台验证。 */
export async function assertLocalAliases(
  root: string,
  rules: SandboxPolicy['filesystem']['rules'],
) {
  // 已显式共享的只读文件仅在存在受保护 inode 时逐个检查；
  // 普通文件与共享目录内的链接、目录及设备仍然检查。
  const aliases = new Map<
    string,
    {
      path: string
      total: bigint
      count: bigint
      access: string
      shared: boolean
    }
  >()
  const rootDevice = (await fs.lstat(root, { bigint: true })).dev
  const hasShared = rules.some((rule) => rule.shared && contains(root, rule.path))
  const denied = hasShared ? await deniedIdentities(rootDevice, rules) : new Set<string>()
  await walk(
    root,
    async (entry, stat) => {
      const current = ruleAt(entry, rules)
      if (stat.isSymbolicLink()) {
        if (process.platform === 'win32') {
          let target: string
          try {
            target = await resolveWindowsLinkTarget(entry, root)
          } catch (cause) {
            throw new SandboxError(
              'SANDBOX_UNSUPPORTED_POLICY',
              '无法安全解析重解析点：' + entry + '。请确认目标位于同一授权目录内，或移除无效链接。',
              cause,
            )
          }
          const destination = ruleAt(target, rules)
          // 正常资源联接可能跨越共享只读目录与其他已授权目录。
          // 仅允许链接到已有授权对象，不能借链接打开拒绝路径或其祖先。
          const sharedAlias =
            (current?.shared || destination?.shared) &&
            current &&
            destination &&
            current.access !== 'deny' &&
            destination.access !== 'deny' &&
            !rules.some((rule) => rule.access === 'deny' && contains(target, rule.path))
          if (
            !contains(root, target) ||
            (current?.access !== 'deny' &&
              rules.some((rule) => rule.access === 'deny' && contains(target, rule.path))) ||
            (current?.access !== destination?.access && !sharedAlias)
          )
            throw new SandboxError(
              'SANDBOX_UNSUPPORTED_POLICY',
              '重解析点跨越文件权限边界：' + entry + ' → ' + target,
            )
        }
        return false
      }
      if (stat.dev !== rootDevice)
        throw new SandboxError('SANDBOX_UNSUPPORTED_POLICY', '授权路径包含其他文件系统')
      if (stat.isDirectory()) return true
      if (!stat.isFile())
        throw new SandboxError(
          'SANDBOX_UNSUPPORTED_POLICY',
          '授权路径包含设备或 IPC 文件，无法证明隔离',
        )
      if (stat.nlink > 1n) {
        const id = identity(stat)
        const access = current?.access ?? 'deny'
        const shared = current?.shared === true && access === 'read'
        const prior = aliases.get(id)
        if (denied.has(id) && access !== 'deny')
          throw new SandboxError(
            'SANDBOX_UNSUPPORTED_POLICY',
            '硬链接指向显式禁止访问的文件：' + entry,
          )
        if (prior && (prior.access !== access || prior.total !== stat.nlink))
          throw new SandboxError(
            'SANDBOX_UNSUPPORTED_POLICY',
            '硬链接别名跨越不同权限规则：' + prior.path + ' 与 ' + entry,
          )
        aliases.set(id, {
          path: prior?.path ?? entry,
          total: stat.nlink,
          count: (prior?.count ?? 0n) + 1n,
          access,
          shared: shared && (prior?.shared ?? true),
        })
      }
      return false
    },
    (entry) => {
      const rule = ruleAt(entry, rules)
      // 普通文件如果链接到共享目录，其链接总数将超过本次普通扫描计数，仍会被拒绝。
      // 有显式拒绝对象的多链接身份时不能走此优化，否则可能漏掉禁止文件的别名。
      return denied.size === 0 && rule?.shared === true && rule.access === 'read'
    },
  )
  const external = [...aliases.values()].find(
    (value) => value.total !== value.count && !value.shared,
  )
  if (external)
    throw new SandboxError(
      'SANDBOX_UNSUPPORTED_POLICY',
      '文件存在授权目录外的硬链接：' +
        external.path +
        '（目录内 ' +
        external.count +
        ' 个，总计 ' +
        external.total +
        ' 个）。普通授权文件不得共享树外数据；已信任的共享资源可明确配置为共享只读，其他文件请使用独立副本。',
    )
}
