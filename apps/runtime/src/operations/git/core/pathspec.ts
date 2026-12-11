import { assertSafeRelativePath } from '../../../workspace/filesystem/path-safety'

export function regularMode(mode: string) {
  return mode === '100644' || mode === '100755'
}
export function safePath(file: string) {
  try {
    assertSafeRelativePath(file)
    return true
  } catch {
    return false
  }
}
export function exactPaths(files: string[]) {
  return files.flatMap((file) => [':(top,literal)' + file, ':(top,literal,exclude)' + file + '/'])
}
export function batches(files: string[]) {
  const result: string[][] = []
  let group: string[] = [],
    size = 0
  for (const file of files) {
    const length = file.length * 4 + 80
    if (group.length && size + length > 12000) {
      result.push(group)
      group = []
      size = 0
    }
    group.push(file)
    size += length
  }
  if (group.length) result.push(group)
  return result
}
