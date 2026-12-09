import fs from 'node:fs'
import path from 'node:path'

/** 已解析执行计划：只在 Runtime 内使用，不向云端暴露真实路径。 */
export interface ExecutionTarget {
  executable: string
  args: string[]
  /** 单个明确子项目执行时使用已核验的真实目录。 */
  cwd?: string
  /** 项目工具的 PATH 前缀，支持其正常子进程查找。 */
  binPaths?: string[]
}

/** 按当前系统 PATH 查找固定入口，禁止空 PATH 段及相对路径。 */
export function resolvePathProgram(program: string, cwd: string): string | undefined {
  const windows = process.platform === 'win32'
  const directories = (process.env.PATH ?? process.env.Path ?? '').split(path.delimiter)
  const extensions = (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .filter((ext) => /^\.(?:exe|com|cmd|bat)$/i.test(ext))
  const names =
    windows && !path.extname(program)
      ? [...extensions.map((ext) => program + ext), program]
      : [program]
  const candidates = /[\\/]/.test(program)
    ? [path.resolve(cwd, program)]
    : directories
        .filter((dir) => path.isAbsolute(dir))
        .flatMap((dir) => names.map((name) => path.join(dir, name)))
  for (const file of candidates) {
    try {
      if (!fs.statSync(file).isFile()) continue
      if (!windows) fs.accessSync(file, fs.constants.X_OK)
      // Windows 启动器保留原始绝对路径（其相对入口依赖所在目录）。
      return windows ? file : fs.realpathSync(file)
    } catch {
      /* 不存在或不可执行时继续查找。 */
    }
  }
}
