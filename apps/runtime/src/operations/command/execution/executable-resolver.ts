import fs from 'node:fs'
import path from 'node:path'

/** 优先按系统 PATH 查找固定入口，再查找工作区本地工具；忽略空或相对 PATH。 */
export function resolvePathProgram(program: string, cwd: string): string | undefined {
  const windows = process.platform === 'win32'
  const directories = [
    ...(process.env.PATH ?? process.env.Path ?? '').split(path.delimiter),
    path.join(cwd, 'node_modules', '.bin'),
  ]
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
