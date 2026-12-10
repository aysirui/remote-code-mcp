export function bounded<T>(values: T[], limit: number, bytes: number, skippedCount = 0) {
  const items: T[] = []
  let size = 0
  for (const value of values) {
    const length = Buffer.byteLength(JSON.stringify(value)) + 1
    if (items.length >= limit || size + length > bytes) break
    items.push(value)
    size += length
  }
  const truncated = items.length < values.length
  return { items, complete: !truncated && !skippedCount, truncated, skippedCount }
}
