import { SpawnCommandExecutionProvider } from './spawn-provider'
import type { CommandExecutionProvider } from './types'

/** 默认在本机运行；此能力不承诺文件、网络或资源隔离。 */
export const commandExecutionProvider: CommandExecutionProvider =
  new SpawnCommandExecutionProvider()
