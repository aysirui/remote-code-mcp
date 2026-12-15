import type { SandboxDetection, SandboxOptions, SandboxPolicy, SandboxProcess } from '../types'

/** 内部适配器契约；具体后端不进入公共 API，未来可替换。 */
export interface SandboxAdapter {
  detect(policy?: SandboxPolicy): Promise<SandboxDetection>
  spawn(options: SandboxOptions): Promise<SandboxProcess>
  /** 返回明确的系统基础只读授权，不启动 SDK，也不检测原生依赖。 */
  systemReadPaths(): Promise<readonly string[]>
}
