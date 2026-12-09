/** Command 执行请求仅由 Runtime 内部构造，不直接接收远程 MCP 入参。 */
export interface CommandExecutionRequest {
  /** 实际执行程序。 */
  executable: string
  /** 原始参数数组，不拼接为 Shell 字符串。 */
  args: string[]
  /** 已校验的工作区根目录。 */
  cwd: string
  /** 允许继承的运行环境。 */
  env: NodeJS.ProcessEnv
  /** 执行时限（毫秒）。 */
  timeoutMs: number
  /** 合并输出字节上限。 */
  outputLimitBytes: number
}

/** 执行结果只返回有限长度的合并输出，不暴露子进程对象或本地运行环境。 */
export interface CommandExecutionResult {
  /** 进程退出码，信号终止或无法取得退出码时为 null。 */
  exitCode: number | null
  /** 已收集的标准输出和标准错误，UTF-8 字节数不超过请求上限。 */
  output: string
  /** 输出是否因大小限制而截断。 */
  truncated: boolean
  /** 进程是否在执行时限内未退出；优先于退出码解释结果。 */
  timedOut: boolean
}

/** 能力声明明确区分进程管理与真正的 OS 隔离，避免将普通 spawn 误报为沙箱。 */
export interface CommandExecutionCapabilities {
  processTreeTermination: 'best-effort'
  filesystemIsolation: false
  networkIsolation: false
  resourceLimits: false
}

/** 执行后端接口为后续接入 OS 沙箱保留边界；当前实现仍是普通子进程执行。 */
export interface CommandExecutionProvider {
  /** 实际执行环境支持的隔离及进程管理能力。 */
  readonly capabilities: CommandExecutionCapabilities
  /** 启动已经通过命令策略校验的请求。 */
  run(request: CommandExecutionRequest): Promise<CommandExecutionResult>
}
