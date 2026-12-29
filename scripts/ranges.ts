export function firstBlock(height: number, count: number) {
  if (!Number.isSafeInteger(height) || !Number.isSafeInteger(count) || count <= 0 || height < count)
    throw Error('Expected end block and positive block count')
  return height - count + 1
}

// Consecutive blocks can skip a second. Keep the page just before such a gap
// so the archive proves coverage all the way back to the requested boundary.
export function savedRange<T extends { start: number }>(saved: T[], cutoff: number) {
  const first = saved.findLastIndex((page) => page.start <= cutoff)
  return saved.slice(Math.max(0, first))
}
