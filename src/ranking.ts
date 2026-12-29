import {
  defaultRule,
  type Report,
  bucketCount,
  type Page,
  type Row,
  type Hex,
  type Swap,
} from './model.ts'

export function rank(
  pages: Page[],
  seconds: number,
  end = pages.at(-1)?.end ?? 0,
  bucketSeconds = seconds / bucketCount,
) {
  const begin = end - seconds
  const rows = new Map<Hex, Row>()
  // A routed transaction may visit a pool several times. Count its combined contribution.
  const current = new Map<Hex, { hash: Hex; bps: number }>()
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
          transactions: 0,
          largestTx: null,
          largestBps: 0,
          concentration: null,
          previousBps: null,
          series: [],
        }
        rows.set(s.pool, row)
      }
      row.swaps++
      row.bps += s.bps
      let tx = current.get(s.pool)
      if (!tx || tx.hash !== s.hash) {
        row.transactions++
        tx = { hash: s.hash, bps: 0 }
        current.set(s.pool, tx)
      }
      tx.bps += s.bps
      if (tx.bps > row.largestBps) {
        row.largestBps = tx.bps
        row.largestTx = s.hash
      }
      row.lp = row.lp === null || s.lp === null ? null : row.lp + s.lp
      row.volume = row.volume === null || s.volume === null ? null : row.volume + s.volume
      row.depth = s.depth
      row.last = s.time
      row.lastFee = s.fee
      const i = bucketCount - 1 - Math.floor((end - s.time) / bucketSeconds)
      // Block order can revisit an earlier timestamp. Compact the indexed slots once below.
      const bucket = (row.series[i] ??= [i, 0, 0, 0, 0])
      bucket[1] += s.lp ?? 0
      bucket[2] += s.volume ?? 0
      bucket[3]++
      bucket[4] += s.bps
    }
  }
  for (const row of rows.values()) {
    row.series = row.series.filter(Boolean)
    if (row.lp === null)
      for (const bucket of row.series) {
        bucket[1] = 0
        bucket[2] = 0
      }
    if (row.bps > 0) row.concentration = 100 * (row.largestBps / row.bps)
  }
  return [...rows.values()].sort(
    (a, b) => b.bps - a.bps || b.swaps - a.swaps || a.id.localeCompare(b.id),
  )
}

export function evidence(
  pages: Page[],
  pool: string,
  seconds: number,
  end: number,
  throughBlock = Infinity,
) {
  const events: Swap[] = []
  for (const p of pages) {
    if (p.from > throughBlock) break
    if (p.end <= end - seconds || p.start > end) continue
    for (const s of p.swaps)
      if (s.pool === pool && s.block <= throughBlock && s.time > end - seconds && s.time <= end)
        events.push(s)
  }
  return events.reverse()
}
export function summary(pages: Page[], seconds: number, fitHistory = false) {
  const latest = pages.at(-1)
  const relevant = pages.filter((p) => p.end > (latest?.end ?? 0) - seconds)
  const start = Math.max(relevant[0]?.start ?? 0, (latest?.end ?? 0) - seconds + 1)
  // Browser history grows from a few seconds. Keep buckets anchored at the report's right edge.
  const bucketSeconds = fitHistory
    ? Math.max(1, Math.ceil(((latest?.end ?? 0) - start + 1) / bucketCount))
    : seconds / bucketCount
  const rows = rank(relevant, seconds, latest?.end, bucketSeconds)
  const previousEnd = (latest?.end ?? 0) - seconds
  const previousStart = previousEnd - seconds + 1
  // The first second may begin midway through a block batch. Require earlier history.
  if (pages.length && pages[0]!.start < previousStart) {
    const previous = new Map<Hex, number>()
    for (const p of pages) {
      if (p.end < previousStart || p.start > previousEnd) continue
      for (const s of p.swaps) {
        if (s.time >= previousStart && s.time <= previousEnd)
          previous.set(s.pool, (previous.get(s.pool) ?? 0) + s.bps)
      }
    }
    for (const row of rows) row.previousBps = previous.get(row.id) ?? 0
  }
  return {
    seconds,
    rows,
    start,
    bucketSeconds,
    end: latest?.end ?? 0,
    block: latest?.to ?? 0,
    blockHash: latest?.hash ?? null,
    availableSeconds: latest ? latest.end - pages[0]!.start + 1 : 0,
    from: relevant[0]?.from ?? 0,
    excluded: relevant.reduce((n, p) => n + p.excluded, 0),
    unpriced: relevant.reduce((total, p) => {
      const begin = (latest?.end ?? 0) - seconds
      if (p.start > begin) return total + p.unpriced
      return total + p.swaps.filter((s) => s.time > begin && s.lp === null).length
    }, 0),
    eth: latest?.eth ?? null,
  }
}

export function replay(pages: Page[], seconds: number): Report {
  return {
    ...summary(pages, seconds),
    mode: 'replay',
    telegram: false,
    rule: { ...defaultRule },
    hits: [],
  }
}
