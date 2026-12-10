import path from 'node:path'

import type { z } from 'zod'

import { McpToolDefinitions, McpToolInputs, McpToolOutputs } from '@rcm/protocol'

import type { McpToolContext } from '../register'

/** 组件资源随 Server 分发，URI 同时用于宿主缓存。 */
export const filePreviewResource = {
  name: '文件预览',
  uri: 'ui://rcm/file-preview-v3.html',
  mimeType: 'text/html;profile=mcp-app',
  description: '在 MCP Apps 客户端显示已授权的图片、音频和视频',
  // 相对于 Server 内置资源根目录的组件路径。
  path: 'mcp/file-preview.html',
}

const inputSchema = McpToolInputs['file.preview']
/** 模型可见的预览元数据，媒体数据由 MCP Apps 宿主交给组件。 */
const outputSchema = McpToolOutputs['file.preview']

/**
 * 沿用工作区读取授权，通过设备流取得媒体卡片所需的数据。
 * @param input 目标工作区和媒体相对路径。
 * @param context 请求身份及设备路由。
 * @param signal 当前 MCP 调用的取消信号。
 * @returns 原媒体或缩略图字节、卡片元数据与可选的原图下载定位。
 */
async function previewFile(
  { workspaceId, path: relative }: z.output<typeof inputSchema>,
  { rpc, transfers, userId, clientId }: McpToolContext,
  signal: AbortSignal,
) {
  const settings = await rpc.runtimeSettings(userId, workspaceId, 'file.read')
  const preview = await transfers.readPreview(
    (transfer) =>
      rpc.execute(
        userId,
        clientId,
        workspaceId,
        'file.read',
        {
          path: relative,
          encoding: 'stream',
          mediaPreview: true,
          transfer,
        },
        settings,
      ),
    signal,
    settings,
  )
  return {
    bytes: preview.bytes,
    originalFile:
      preview.metadata.originalSize === undefined ? undefined : { workspaceId, path: relative },
    metadata: outputSchema.parse({
      ...preview.metadata,
      name: path.posix.basename(relative),
    }),
  }
}

/** file_preview 的工具契约及组件专用响应。 */
export const filePreview = {
  name: 'file_preview',
  description: McpToolDefinitions['file.preview'].description,
  readOnly: McpToolDefinitions['file.preview'].readOnly,
  inputSchema,
  outputSchema,
  execute: previewFile,
  meta: { ui: { resourceUri: filePreviewResource.uri } },
  formatResult: ({ bytes, metadata, originalFile }: Awaited<ReturnType<typeof previewFile>>) => ({
    content: [{ type: 'text' as const, text: JSON.stringify(metadata) }],
    structuredContent: metadata,
    _meta: { 'rcm/previewMedia': bytes.toString('base64'), 'rcm/originalFile': originalFile },
  }),
}
