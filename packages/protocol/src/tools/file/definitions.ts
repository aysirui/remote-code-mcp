/** file 领域的操作元数据，与输入输出契约就近组织。 */
export const FileDefinitions = {
  'file.list': {
    permission: 'fileRead',
    label: '浏览目录',
    description: '列出已授权工作区内指定目录的文件和子目录',
    summary: '读取目录清单',
    approvalTitle: '目录查询审批',
    readOnly: true,
  },
  'file.stat': {
    permission: 'fileRead',
    label: '读取文件属性',
    description: '查询路径类型及文件原始字节数，可在读取前核对大小上限',
    summary: '读取文件属性',
    approvalTitle: '文件属性查询审批',
    readOnly: true,
  },
  'file.read': {
    permission: 'fileRead',
    label: '读取文件',
    description:
      '读取工作区文件。默认 utf8 读取文本。stream 签发一次性下载地址，须实际 GET 才能取得原文件。容量由工作区有效配置决定。支持 MCP Apps 的客户端可用 file_preview 展示媒体',
    summary: '读取文件内容',
    approvalTitle: '文件读取审批',
    readOnly: true,
  },
  'file.search': {
    permission: 'fileRead',
    label: '搜索文件',
    description: '在已授权工作区内搜索包含指定文本的行，返回相对路径、行号和匹配文本',
    summary: '搜索工作区文本',
    approvalTitle: '文件搜索审批',
    readOnly: true,
  },
  'file.find': {
    permission: 'fileRead',
    label: '查找文件和目录',
    description:
      '在已授权工作区内按名称匹配递归查找文件或目录，支持 * 和 ? 通配符及类型筛选，不读取正文',
    summary: '查找工作区文件和目录',
    approvalTitle: '文件查找审批',
    readOnly: true,
  },
  'file.write': {
    permission: 'fileWrite',
    label: '写入文件',
    description:
      '将实际内容写入工作区。attachment 从服务端信任的附件地址取回并写入；utf8 写入文本；stream 签发按工作区配置限时有效的一次性地址，直接 PUT 完整原始字节，无需 OAuth 请求头。覆盖须提供基于原版本的 expectedSha256；written=true 表示文件落盘',
    summary: '写入文件',
    approvalTitle: '文件写入审批',
    readOnly: false,
  },
  'file.mkdir': {
    permission: 'fileWrite',
    label: '创建目录',
    description: '在已授权工作区内创建目录，可选择递归创建父目录',
    summary: '创建目录',
    approvalTitle: '目录创建审批',
    readOnly: false,
  },
  'file.move': {
    permission: 'fileWrite',
    label: '移动文件',
    description: '移动或重命名已授权工作区内的文件或目录',
    summary: '移动或重命名文件',
    approvalTitle: '文件移动审批',
    readOnly: false,
  },
  'file.copy': {
    permission: 'fileWrite',
    additionalPermissions: ['fileRead'],
    label: '复制文件',
    description:
      '在已授权工作区内复制普通文件（支持文本和二进制），须同时具有文件读取与写入权限，不覆盖目标，不递归复制目录',
    summary: '复制本地文件',
    approvalTitle: '文件复制审批',
    readOnly: false,
  },
  'file.delete': {
    permission: 'fileWrite',
    label: '删除文件',
    description: '删除已授权工作区内的文件或目录；递归删除需设置 recursive，并遵循本机审批策略',
    summary: '删除文件或目录',
    approvalTitle: '文件删除审批',
    readOnly: false,
  },
} as const

/** 文件预览由 Server 组合读取能力，不是独立设备 RPC。 */
export const FilePreviewDefinitions = {
  'file.preview': {
    label: '预览文件',
    description:
      '在支持 MCP Apps 的客户端中展示图片、音频和视频。大图展示缩略图并提供原图下载。需要原文件字节时，使用 file_read stream 下载',
    readOnly: true,
  },
} as const
