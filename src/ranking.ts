import { bucketCount, type Page, type Row, type Hex, type Swap } from './model.ts'

export function rank(pages: Page[], seconds: number, end = pages.at(-1)?.end ?? 0) {
  const begin = end - seconds
  const rows = new Map<Hex, Row>()
  for (const page of pages) {
    if (page.end <= begin || page.start > end) continue
    const pools = new Map(page.pools.map((p) => [p.id, p]))
    for (const s of page.swaps) {
      if (s.time <= begin || s.time > end) continue
      let row = rows.get(s.pool)
      if (!row) {
        row = {
          ...pools.get(s.pool)!,
          swaps: 0,
          volume: 0,
          lp: 0,
          depth: null,
          bps: 0,
          last: 0,
          lastFee: 0,
          series: [],
        }
        rows.set(s.pool, row)
      }
      row.swaps++
      row.bps += s.bps
      row.lp = row.lp === null || s.lp === null ? null : row.lp + s.lp
      row.volume = row.volume === null || s.volume === null ? null : row.volume + s.volume
      row.depth = s.depth
      row.last = s.time
      row.lastFee = s.fee
      const i = Math.floor(((s.time - begin - 1) * bucketCount) / seconds)
      let bucket = row.series.at(-1)
      if (!bucket || bucket[0] !== i) {
        bucket = [i, 0, 0, 0]
        row.series.push(bucket)
      }
      bucket[1] += s.lp ?? 0
      bucket[2] += s.volume ?? 0
      bucket[3]++
    }
  }
  return [...rows.values()].sort(
    (a, b) => b.bps - a.bps || b.swaps - a.swaps || a.id.localeCompare(b.id),
  )
}

export function evidence(pages: Page[], pool: string, seconds: number, end: number) {
  const events: Swap[] = []
  for (const p of pages) {
    if (p.end <= end - seconds || p.start > end) continue
    for (const s of p.swaps)
      if (s.pool === pool && s.time > end - seconds && s.time <= end) events.push(s)
  }
  return events.reverse()
}
export function summary(pages: Page[], seconds: number) {
  const latest = pages.at(-1)
  const relevant = pages.filter((p) => p.end > (latest?.end ?? 0) - seconds)
  return {
    seconds,
    rows: rank(relevant, seconds),
    start: Math.max(relevant[0]?.start ?? 0, (latest?.end ?? 0) - seconds + 1),
    end: latest?.end ?? 0,
    block: latest?.to ?? 0,
    from: relevant[0]?.from ?? 0,
    excluded: relevant.reduce((n, p) => n + p.excluded, 0),
    unpriced: relevant.reduce((n, p) => n + p.unpriced, 0),
    eth: latest?.eth ?? null,
  }
}
