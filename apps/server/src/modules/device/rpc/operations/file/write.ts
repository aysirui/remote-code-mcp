import { DeviceRpcError } from '../../errors'
import type { RpcOperationHandler } from '../context'

export const fileWriteHandler: RpcOperationHandler = {
  validate({ payload }, settings) {
    // 文本写入在发送设备消息前按当前工作区限制校验原始 UTF-8 字节数。
    if (
      payload &&
      typeof payload === 'object' &&
      'content' in payload &&
      typeof payload.content === 'string' &&
      Buffer.byteLength(payload.content, 'utf8') > settings.fileTextLimitBytes
    )
      throw new DeviceRpcError('FILE_TOO_LARGE')
  },
}
