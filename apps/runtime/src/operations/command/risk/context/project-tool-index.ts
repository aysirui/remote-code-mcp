import fs from 'node:fs'
import path from 'node:path'

import type { ExecutionTarget } from './executable-resolver'
import type { ProjectContext } from './project-context'

/** 通过实际依赖的 package.json bin 映射确定 Node CLI 入口，不执行 .bin 中任意可替换的 shim。 */
export function resolveProjectTool(
  project: ProjectContext,
  cwd: string,
  executable: string,
  packages: readonly string[] | undefined,
  args: string[],
): ExecutionTarget | undefined {
  for (const dir of [...new Set([cwd, project.root])]) {
    const manifest = project.manifest(dir)
    const dependencies = {
      ...manifest?.dependencies,
      ...manifest?.devDependencies,
      ...manifest?.optionalDependencies,
    }
    // 未预置工具画像时，仅在项目已声明的同名依赖中寻找真实 CLI 入口，不遍历所有依赖。
    const candidates =
      packages ?? Object.keys(dependencies).filter((name) => name.split('/').at(-1) === executable)
    for (const name of candidates) {
      if (!Object.hasOwn(dependencies, name)) continue
      const packageDir = project.inside(path.join(dir, 'node_modules', name))
      if (!packageDir) continue
      const pkg = project.manifest(packageDir)
      if (pkg?.name !== name) continue
      const bin =
        typeof pkg.bin === 'string' && name.split('/').at(-1) === executable
          ? pkg.bin
          : typeof pkg.bin === 'object' && pkg.bin && Object.hasOwn(pkg.bin, executable)
            ? pkg.bin[executable]
            : undefined
      if (typeof bin !== 'string' || path.isAbsolute(bin)) continue
      const entry = project.inside(path.resolve(packageDir, bin))
      if (!entry || !entry.startsWith(packageDir + path.sep) || !project.identity(entry)) continue
      // 仅支持确认为 Node 的 CLI 入口；不把任意 shell/native bin 当 JS 运行。
      let fd: number | undefined
      try {
        fd = fs.openSync(entry, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK)
        const prefix = Buffer.alloc(128)
        const length = fs.readSync(fd, prefix, 0, prefix.length, 0)
        if (
          !/\.(?:[cm]?js)$/i.test(entry) &&
          !/^#![^\r\n]*\bnode\b/.test(prefix.subarray(0, length).toString())
        )
          continue
      } catch {
        continue
      } finally {
        if (fd !== undefined) fs.closeSync(fd)
      }
      const binPaths = [...new Set([cwd, project.root])]
        .map((item) => project.inside(path.join(item, 'node_modules', '.bin')))
        .filter((item): item is string => !!item)
      if (!project.identity(process.execPath)) continue
      return { executable: process.execPath, args: [entry, ...args], binPaths, cwd }
    }
  }
}
