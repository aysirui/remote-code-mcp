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

/** 依赖目录不是凭据，显式读取允许访问，直接修改及 Git 操作仍受保护。 */
export const isDependencyDirectory = (name: string) => /^(node_modules|\.pnpm)$/i.test(name)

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

/** 资源访问场景：读取、普通修改、只创建证书文件或目录。 */
export type PathAccess = 'read' | 'mutation' | 'create-file' | 'create-directory'

/** 非敏感依赖路径仅在读取时开放；证书创建不等于授权读取或覆盖。 */
export const isProtected = (name: string) => isSensitive(name) || isDependencyDirectory(name)

/** 仅允许创建证书或密钥，不据文件名推断凭据是否真实。 */
export const isCertificateFile = (name: string) => sensitiveExtensionPattern.test(name)

/** 保留命中片段供本机诊断；创建仅放宽证书目录及末端证书文件，其他凭据仍受保护。 */
export function assertNoSensitiveSegment(
  target: string,
  segments: string[],
  access: PathAccess = 'mutation',
) {
  const matchedSegment = segments.find((name, index) => {
    if (access === 'read') return isSensitive(name)
    if (access === 'create-directory' && name.toLowerCase() === 'certs') return false
    if (access === 'create-file') {
      if (
        name.toLowerCase() === 'certs' &&
        index < segments.length - 1 &&
        isCertificateFile(segments.at(-1)!)
      )
        return false
      if (
        index === segments.length - 1 &&
        !forbidden.has(name.toLowerCase()) &&
        !name.toLowerCase().startsWith('.env.') &&
        isCertificateFile(name)
      )
        return false
    }
    return isProtected(name)
  })
  if (matchedSegment !== undefined)
    throw Object.assign(Error('SENSITIVE_PATH_DENIED'), {
      path: target,
      rule: 'sensitive-path-segment',
      matchedSegment,
    })
}
