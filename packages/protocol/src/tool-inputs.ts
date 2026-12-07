import { z } from 'zod'

import { DEFAULT_SETTINGS, runtimeSettingDefinitions } from './settings'

/** 文件工具的 UTF-8 正文上限，单位为原始字节。 */
export const FILE_TEXT_LIMIT_BYTES = DEFAULT_SETTINGS.fileTextLimitBytes

/** 单次原文件流传输上限，单位为字节。 */
export const FILE_BINARY_LIMIT_BYTES = DEFAULT_SETTINGS.fileBinaryLimitBytes

/** 媒体卡片接收的原文件或缩略图的字节上限。 */
export const FILE_PREVIEW_LIMIT_BYTES = DEFAULT_SETTINGS.filePreviewLimitBytes

/** 大图预览缩略图的最长边，单位为像素。 */
export const FILE_THUMBNAIL_MAX_EDGE = 768

/** 控制消息中的短期设备传输凭证；Relay URL 始终由 Runtime 根据当前 Server 生成。 */
export const FileTransferSchema = z.object({
  id: z.uuid().describe('本次文件传输的唯一标识'),
  key: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .describe('仅对应设备 RPC 可见的一次性传输凭证'),
})

/** 文件读取模式，分别对应 UTF-8 文本和 HTTP 字节流。 */
export const FileReadModeSchema = z.enum(['utf8', 'stream'])

/** 文件读取的基础参数；省略 encoding 时读取 UTF-8 文本。 */
export const FileReadInputSchema = z.object({
  path: z.string().min(1).max(500).describe('相对于工作区根目录的文件路径'),
  encoding: FileReadModeSchema.default('utf8').describe(
    '读取方式：utf8 返回文本，stream 通过 HTTP 传输文件字节',
  ),
})

/** 写入字段共用于 MCP 和设备 RPC，原文件字节通过独立 HTTP 请求传输。 */
const FileWriteFields = z.object({
  path: z.string().min(1).max(500).describe('待写入文件的工作区相对路径'),
  encoding: z
    .enum(['utf8', 'stream'])
    .default('utf8')
    .describe('写入方式：utf8 提交文本正文，stream 获取原文件上传地址'),
  content: z
    .string()
    .max(runtimeSettingDefinitions.fileTextLimitBytes.max)
    .optional()
    .describe('UTF-8 正文，默认最多 512 KiB，受工作区配置限制（系统上限 2 MiB）；仅 utf8 模式填写'),
  size: z
    .number()
    .int()
    .min(0)
    .max(runtimeSettingDefinitions.fileBinaryLimitBytes.max)
    .optional()
    .describe('上传文件的精确原始字节数，受工作区有效配置限制；仅 stream 模式填写'),
  expectedSha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional()
    .describe('原文件字节的 SHA-256；覆盖已有文件时必须提供，新建文件时省略'),
})

/** 校验 UTF-8 正文和声明字节数；设备使用的受控中继允许省略长度。 */
function validateFileWrite(
  {
    encoding,
    content,
    size,
  }: Pick<z.infer<typeof FileWriteFields>, 'encoding' | 'content' | 'size'>,
  context: z.RefinementCtx,
  canStreamWithoutSize = false,
) {
  if (encoding === 'utf8') {
    if (
      content === undefined ||
      content.includes('\0') ||
      new TextEncoder().encode(content).byteLength >
        runtimeSettingDefinitions.fileTextLimitBytes.max ||
      size !== undefined
    )
      context.addIssue({
        code: 'custom',
        path: ['content'],
        message: '请提供不含 NUL 且不超过系统上限 2 MiB 的 UTF-8 正文，省略 size',
      })
  } else if ((!canStreamWithoutSize && size === undefined) || content !== undefined) {
    context.addIssue({
      code: 'custom',
      path: ['size'],
      message: '请提供上传文件的原始字节数，省略 content',
    })
  }
}

/** MCP 文件写入参数，支持文本、直接上传和客户端提供的附件。 */
export const FileWriteInputSchema = FileWriteFields.extend({
  encoding: z
    .enum(['utf8', 'stream', 'attachment'])
    .default('utf8')
    .describe('utf8 写入正文；stream 领取 PUT 地址；attachment 保存客户端提供的附件'),
  file: z
    .object({
      download_url: z.url().max(8192).describe('客户端提供的附件临时下载地址'),
      file_id: z.string().min(1).max(300).describe('文件来源分配的附件标识'),
      mime_type: z.string().optional().describe('客户端声明的 MIME 类型'),
      file_name: z.string().optional().describe('客户端声明的文件名，保存路径由 path 指定'),
    })
    .strict()
    .optional()
    .describe('仅 attachment 模式使用，须引用已提供或实际产出的文件'),
}).superRefine(({ encoding, content, size, file }, context) => {
  if (encoding === 'attachment') {
    if (!file || content !== undefined || size !== undefined)
      context.addIssue({
        code: 'custom',
        path: ['file'],
        message: '请提供附件，省略 content 和 size',
      })
    return
  }
  if (file)
    context.addIssue({
      code: 'custom',
      path: ['file'],
      message: '仅 attachment 模式可提供附件',
    })
  validateFileWrite({ encoding, content, size }, context)
})

/** 登记命令使用 ID；临时命令使用程序和完整参数，遵循本地命令权限及安全规则。两种形式不能混用。 */
export const CommandRunInputSchema = z.union([
  z
    .object({
      command: z
        .string()
        .regex(/^[a-z][a-z0-9_-]{1,39}$/)
        .describe('本地登记的命令 ID；与 executable、args 互斥'),
    })
    .strict(),
  z
    .object({
      executable: z
        .string()
        .trim()
        .min(1)
        .max(260)
        .regex(/^[^\r\n\0]+$/)
        .describe('临时命令的可执行程序；是否审批由本机命令策略与风险规则决定'),
      args: z
        .array(
          z
            .string()
            .max(500)
            .regex(/^[^\r\n\0]*$/),
        )
        .max(20)
        .default([])
        .describe('临时命令的完整参数数组，默认空数组；仅与 executable 一起使用'),
    })
    .strict(),
])
/** 命令执行参数，区分登记命令与临时程序两种互斥形式。 */
export type CommandRunInput = z.infer<typeof CommandRunInputSchema>

/**
 * 所有工具的参数校验 Schema。
 * 外部输入必须先经过 Zod 检验，再由 Runtime 进行路径和权限安全校验。
 */
export const ToolInputs = {
  'file.list': z.object({
    path: z.string().default('.').describe('相对于工作区根目录的目录路径，默认工作区根目录'),
  }),
  'file.stat': FileReadInputSchema.pick({ path: true }),
  'file.read': FileReadInputSchema.extend({
    transfer: FileTransferSchema.optional(),
    mediaPreview: z
      .literal(true)
      .optional()
      .describe('由 Server 的 file_preview 设置，使用 stream 传输可展示的媒体或大图缩略图'),
  }).refine(({ encoding, mediaPreview }) => !mediaPreview || encoding === 'stream'),
  'file.search': z.object({
    path: z
      .string()
      .default('.')
      .describe('搜索起点的工作区相对路径，可为文件或目录，默认工作区根目录'),
    query: z
      .string()
      .min(1)
      .max(200)
      .describe('区分大小写的搜索文本，长度为 1 至 200 个字符，不支持正则表达式'),
  }),
  'file.write': FileWriteFields.extend({ transfer: FileTransferSchema.optional() }).superRefine(
    (input, context) => validateFileWrite(input, context, input.transfer !== undefined),
  ),
  'file.mkdir': z.object({
    path: z.string().min(1).max(500).describe('待创建目录的工作区相对路径'),
    recursive: z.boolean().default(false).describe('是否递归创建缺失的父目录，默认 false'),
  }),
  'file.move': z.object({
    from: z.string().min(1).max(500).describe('源文件或目录的工作区相对路径'),
    to: z.string().min(1).max(500).describe('目标工作区相对路径，不覆盖已有目标'),
  }),
  'file.delete': z.object({
    path: z.string().min(1).max(500).describe('待删除文件或目录的工作区相对路径'),
    /** 目录默认只允许删除空目录；递归删除超过目录项安全上限时直接拒绝。 */
    recursive: z
      .boolean()
      .default(false)
      .describe(
        '是否递归删除目录，默认 false；递归删除超过目录项安全上限时直接拒绝，其余按文件修改策略执行',
      ),
    expectedSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional()
      .describe('待删除文件的 SHA-256 摘要，用于检查版本；删除文件时必须提供'),
  }),
  'git.status': z.object({}),
  'git.log': z.object({
    limit: z
      .number()
      .int()
      .min(1)
      .max(runtimeSettingDefinitions.gitLogMaxEntries.max)
      .default(10)
      .describe('返回的最近提交数量，默认 10，最大值由工作区配置限制'),
  }),
  'git.diff': z.object({
    mode: z
      .enum(['unstaged', 'staged', 'all'])
      .default('unstaged')
      .describe('差异范围：未暂存、已暂存或相对于 HEAD 的全部跟踪文件差异'),
    paths: z
      .array(z.string().min(1).max(500))
      .min(1)
      .max(runtimeSettingDefinitions.gitDiffMaxFiles.max)
      .optional()
      .describe('指定工作区相对文件路径，不接受目录通配符；省略时检查整个仓库'),
  }),
  'git.add': z.object({
    paths: z
      .array(z.string().min(1).max(500))
      .min(1)
      .max(runtimeSettingDefinitions.gitAddMaxFiles.max)
      .describe('待暂存文件的工作区相对路径列表，最大数量由工作区配置限制'),
  }),
  'git.commit': z.object({
    message: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .describe('提交说明，去除首尾空白后为 1 至 500 个字符'),
  }),
  'command.list': z.object({}),
  'command.run': CommandRunInputSchema,
}
