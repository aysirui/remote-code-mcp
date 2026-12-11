import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'

import { DEFAULT_SETTINGS } from '@rcm/protocol'

import { SearchScope } from '../../src/operations/file/search/candidates'
import { searchWithRipgrep } from '../../src/operations/file/search/ripgrep'
import { decodeUtf8, readFileBytes } from '../../src/workspace/filesystem/io'
import type { LocalWorkspace } from '../../src/workspace/state'

/**
 * 手动性能基准：比较同一授权候选遍历下的逐文件 Node 读取与 ripgrep 批量匹配。
 * 不作为 CI 时间阈值，不读取用户项目或真实数据；结果仅用于当前机器的相对比较。
 */
async function main() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rcm-search-bench-')))
  const workspace: LocalWorkspace = {
    id: 'search-bench',
    name: 'search-bench',
    root,
    enabled: true,
    policies: {
      fileRead: 'allow',
      fileWrite: 'allow',
      gitRead: 'allow',
      gitWrite: 'allow',
      command: 'allow',
    },
  }
  const settings = DEFAULT_SETTINGS
  const count = 400
  const text = 'export const sample = "ordinary content"\n'.repeat(800)
  const query = 'RCM_BENCHMARK_MATCH'
  try {
    for (let group = 0; group < 10; group++) {
      const directory = path.join(root, 'group-' + group)
      await fs.mkdir(directory)
      for (let i = 0; i < count / 10; i++)
        await fs.writeFile(
          path.join(directory, 'sample-' + i + '.txt'),
          text + (i === 0 && group < 4 ? query + '\n' : ''),
        )
    }

    // 仅保留在基准中的逐文件安全读取对照，不作为生产搜索回退实现。
    async function baseline(needle: string) {
      const scope = new SearchScope(settings)
      const value: { path: string; line: number; text: string }[] = []
      for await (const { relative, stat } of scope.walk(workspace, '.')) {
        if (!stat.isFile()) continue
        const source = decodeUtf8(
          await readFileBytes(workspace, relative, settings.searchMaxFileBytes),
        )
        for (const [index, line] of source.split('\n').entries())
          if (line.includes(needle)) value.push({ path: relative, line: index + 1, text: line })
      }
      return value
    }
    const median = (times: number[]) =>
      Math.round(times.sort((a, b) => a - b)[Math.floor(times.length / 2)])
    for (const needle of [query, 'RCM_BENCHMARK_ABSENT']) {
      const expected = await baseline(needle)
      assert.deepEqual((await searchWithRipgrep(workspace, '.', needle, settings)).value, expected)
      const node: number[] = []
      const rg: number[] = []
      for (let i = 0; i < 3; i++) {
        let start = performance.now()
        await baseline(needle)
        node.push(performance.now() - start)
        start = performance.now()
        await searchWithRipgrep(workspace, '.', needle, settings)
        rg.push(performance.now() - start)
      }
      process.stdout.write(
        JSON.stringify({
          files: count,
          bytesPerFile: Buffer.byteLength(text),
          matches: expected.length,
          nodeMedianMs: median(node),
          ripgrepMedianMs: median(rg),
          runs: 3,
        }) + '\n',
      )
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(String(error) + '\n')
  process.exitCode = 1
})
