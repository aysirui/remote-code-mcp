import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

const sourceRoot = path.resolve(__dirname, '../src')
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(path.join(dir, entry.name)) : [path.join(dir, entry.name)],
  )
}

test('业务模块只允许 Repository 导入数据库连接或 ORM，不保留 Store 兼容层', () => {
  const violations: string[] = []
  for (const file of files(path.join(sourceRoot, 'modules')).filter(
    (file) => file.endsWith('.ts') && !file.endsWith('.repository.ts'),
  )) {
    const source = readFileSync(file, 'utf8')
    if (
      /from ['"][^'"]*(?:database\/database\.service|database\/store|drizzle-orm|mysql2)[^'"]*['"]/.test(
        source,
      ) ||
      /\bthis\.database\.db\b|\bstore\.db\b/.test(source)
    )
      violations.push(path.relative(sourceRoot, file))
  }
  expect(violations).toEqual([])
  expect(existsSync(path.join(sourceRoot, 'infrastructure/database/store.ts'))).toBe(false)
})
