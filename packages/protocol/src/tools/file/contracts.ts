import { z } from 'zod'

import { DEFAULT_SETTINGS, runtimeSettingDefinitions } from '../../settings.js'
import { workspaceId } from '../workspace-id.js'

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

/** 原文件流传输地址过期时间，Unix 毫秒。 */
const expiresAt = z.number().int().optional().describe('传输地址过期时间，Unix 毫秒时间戳')

/** file.list 的设备 RPC 输入和原始结果契约。 */
const fileListInput = z.object({
  path: z.string().default('.').describe('相对于工作区根目录的目录路径，默认工作区根目录'),
})
const fileListOutput = z.array(
  z.object({
    name: z.string().describe('文件或子目录名称'),
    type: z.enum(['directory', 'file']).describe('目录项类型：directory 为目录，file 为文件'),
  }),
)

/** file.stat 的设备 RPC 输入和原始结果契约。 */
const fileStatInput = FileReadInputSchema.pick({ path: true })
const fileStatOutput = z.object({
  path: z.string().describe('工作区内文件或目录的相对路径'),
  type: z.enum(['file', 'directory']).describe('目标类型'),
  size: z.number().int().nonnegative().optional().describe('普通文件的大小，单位为字节'),
})

/** file.read 的设备 RPC 输入和原始结果契约。 */
const fileReadInput = FileReadInputSchema.extend({
  transfer: FileTransferSchema.optional(),
  mediaPreview: z
    .literal(true)
    .optional()
    .describe('由 Server 的 file_preview 设置，使用 stream 传输可展示的媒体或大图缩略图'),
}).refine(({ encoding, mediaPreview }) => !mediaPreview || encoding === 'stream')
const fileReadOutput = z.object({
  content: z.string().optional().describe('完整 UTF-8 文本正文，仅 utf8 模式返回此字段'),
  encoding: FileReadModeSchema.describe('设备读取方式：UTF-8 文本或 HTTP 字节流'),
  mimeType: z
    .string()
    .describe('文本为 text/plain；二进制按内容识别，未知时为 application/octet-stream'),
  size: z.number().int().nonnegative().describe('原始文件大小，单位为字节'),
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .describe('原始文件字节的 SHA-256 摘要，可用于后续写入或删除时的 expectedSha256'),
  originalSize: z
    .number()
    .int()
    .optional()
    .describe('仅缩略图预览提供，表示原图字节数，此时 size 和 sha256 属于缩略图'),
})

/** file.search 的设备 RPC 输入和原始结果契约。 */
const fileSearchInput = z.object({
  path: z
    .string()
    .default('.')
    .describe('搜索起点的工作区相对路径，可为文件或目录，默认工作区根目录'),
  query: z
    .string()
    .min(1)
    .max(200)
    .describe('区分大小写的搜索文本，长度为 1 至 200 个字符，不支持正则表达式'),
})
const fileSearchOutput = z.object({
  value: z
    .array(
      z.object({
        path: z.string().describe('匹配文件的工作区相对路径'),
        line: z.number().int().min(1).describe('从 1 开始的匹配行号'),
        text: z.string().describe('匹配行按工作区配置截断'),
      }),
    )
    .describe('搜索匹配结果列表'),
  complete: z.boolean().describe('是否完成允许搜索范围内的文本搜索'),
  truncated: z.boolean().describe('是否达到搜索路径数、匹配数或匹配行长度限制'),
  skippedCount: z
    .number()
    .int()
    .nonnegative()
    .describe('无法读取的候选项数量，不包含预先排除的敏感目录'),
  warnings: z
    .array(
      z.object({
        code: z.string().describe('搜索未完成的原因代码'),
        count: z.number().int().positive().describe('该原因涉及的候选数量'),
      }),
    )
    .describe('脱敏搜索警告，不返回受保护路径'),
})

/** 按名称查找路径，只返回允许访问的相对路径和类型。 */
const fileFindInput = z.object({
  path: z.string().default('.').describe('工作区内搜索起点，默认根目录'),
  pattern: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[^/\\\\\r\n\0]+$/)
    .describe('名称匹配模式，仅支持 * 和 ? 通配符，不含路径分隔符'),
  type: z
    .enum(['all', 'file', 'directory'])
    .default('all')
    .describe('按普通文件或目录筛选，默认全部'),
  caseSensitive: z.boolean().default(true).describe('是否区分大小写，默认 true'),
})
const fileFindOutput = fileSearchOutput.omit({ value: true }).extend({
  value: z
    .array(
      z.object({
        path: z.string().describe('工作区内匹配的相对路径'),
        type: z.enum(['file', 'directory']).describe('匹配项类型'),
      }),
    )
    .describe('匹配的路径列表'),
})

/** file.write 的设备 RPC 输入和原始结果契约。 */
const fileWriteInput = FileWriteFields.extend({
  transfer: FileTransferSchema.optional(),
}).superRefine((input, context) => validateFileWrite(input, context, input.transfer !== undefined))
const fileWriteOutput = z.object({
  path: z.string().describe('已写入文件的工作区相对路径'),
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .describe('写入后原始文件字节的 SHA-256 摘要'),
  written: z.literal(true).describe('文件已成功写入'),
})

/** file.mkdir 的设备 RPC 输入和原始结果契约。 */
const fileMkdirInput = z.object({
  path: z.string().min(1).max(500).describe('待创建目录的工作区相对路径'),
  recursive: z.boolean().default(false).describe('是否递归创建缺失的父目录，默认 false'),
})
const fileMkdirOutput = z.object({
  path: z.string().describe('目标目录的工作区相对路径'),
  created: z.boolean().describe('是否新建了目录；目录已存在时为 false'),
})

/** file.move 的设备 RPC 输入和原始结果契约。 */
const fileMoveInput = z.object({
  from: z.string().min(1).max(500).describe('源文件或目录的工作区相对路径'),
  to: z.string().min(1).max(500).describe('目标工作区相对路径，不覆盖已有目标'),
})
const fileMoveOutput = z.object({
  from: z.string().describe('原文件或目录的工作区相对路径'),
  to: z.string().describe('移动后文件或目录的工作区相对路径'),
  moved: z.literal(true).describe('文件或目录已成功移动'),
})

/** 文件复制只允许同工作区内的普通文件，不覆盖目标。 */
const fileCopyInput = fileMoveInput.strict()
const fileCopyOutput = z.object({
  from: z.string().describe('源文件的工作区相对路径'),
  to: z.string().describe('目标文件的工作区相对路径'),
  size: z.number().int().nonnegative().describe('复制的原始字节数'),
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .describe('复制后原始字节的 SHA-256'),
  copied: z.literal(true).describe('文件已复制'),
})

/** file.delete 的设备 RPC 输入和原始结果契约。 */
const fileDeleteInput = z.object({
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
})
const fileDeleteOutput = z.object({
  path: z.string().describe('已删除文件或目录的工作区相对路径'),
  deleted: z.literal(true).describe('文件或目录已成功删除'),
})

/** 该业务子领域的设备 RPC 与公开 MCP 契约就近定义。 */
export const FileContracts = {
  'file.list': {
    input: fileListInput,
    output: fileListOutput,
    mcpInput: fileListInput.extend({ workspaceId }),
    mcpOutput: z.object({ value: fileListOutput.describe('指定目录的可访问目录项列表') }),
  },
  'file.stat': {
    input: fileStatInput,
    output: fileStatOutput,
    mcpInput: fileStatInput.extend({ workspaceId }),
    mcpOutput: fileStatOutput,
  },
  'file.read': {
    input: fileReadInput,
    output: fileReadOutput,
    mcpInput: FileReadInputSchema.extend({
      workspaceId,
      encoding: FileReadInputSchema.shape.encoding.describe(
        '读取方式：utf8 返回文本，stream 获取无需 OAuth 请求头的一次性下载地址',
      ),
    }),
    mcpOutput: fileReadOutput
      .omit({ originalSize: true })
      .partial({ mimeType: true, size: true, sha256: true })
      .extend({
        encoding: fileReadOutput.shape.encoding.describe(
          '读取方式：utf8 对应文本，stream 对应原文件下载地址',
        ),
        url: z.string().optional().describe('一次性下载凭据，直接 GET，无需 OAuth 请求头'),
        method: z.literal('GET').optional().describe('下载文件时使用的 HTTP 方法'),
        expiresAt,
      }),
  },
  'file.search': {
    input: fileSearchInput,
    output: fileSearchOutput,
    mcpInput: fileSearchInput.extend({ workspaceId }),
    mcpOutput: fileSearchOutput,
  },
  'file.find': {
    input: fileFindInput,
    output: fileFindOutput,
    mcpInput: fileFindInput.extend({ workspaceId }),
    mcpOutput: fileFindOutput,
  },
  'file.write': {
    input: fileWriteInput,
    output: fileWriteOutput,
    mcpInput: FileWriteInputSchema.safeExtend({ workspaceId }),
    mcpOutput: fileWriteOutput.partial({ sha256: true, written: true }).extend({
      url: z
        .string()
        .optional()
        .describe(
          '按 expiresAt 限时有效的一次性上传凭据，直接 PUT 完整原始字节，无需 OAuth 请求头',
        ),
      method: z.literal('PUT').optional().describe('上传原始字节时使用的 HTTP 方法'),
      expiresAt,
    }),
  },
  'file.mkdir': {
    input: fileMkdirInput,
    output: fileMkdirOutput,
    mcpInput: fileMkdirInput.extend({ workspaceId }),
    mcpOutput: fileMkdirOutput,
  },
  'file.move': {
    input: fileMoveInput,
    output: fileMoveOutput,
    mcpInput: fileMoveInput.extend({ workspaceId }),
    mcpOutput: fileMoveOutput,
  },
  'file.copy': {
    input: fileCopyInput,
    output: fileCopyOutput,
    mcpInput: fileCopyInput.extend({ workspaceId }),
    mcpOutput: fileCopyOutput,
  },
  'file.delete': {
    input: fileDeleteInput,
    output: fileDeleteOutput,
    mcpInput: fileDeleteInput.extend({ workspaceId }),
    mcpOutput: fileDeleteOutput,
  },
} as const

/** 媒体预览由 Server 组合文件读取能力，不定义额外的设备 RPC。 */
export const FilePreviewContract = {
  'file.preview': {
    mcpInput: FileContracts['file.read'].mcpInput.pick({ workspaceId: true, path: true }),
    mcpOutput: fileReadOutput
      .pick({ mimeType: true, size: true, sha256: true, originalSize: true })
      .extend({ name: z.string().describe('预览媒体的文件名') }),
  },
} as const
