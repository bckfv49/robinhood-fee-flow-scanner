import { bucketCount, type Row, type Report } from '../src/model.ts'

export const labels = ['Estimated LP fees', 'Swap volume', 'Swaps']

// A missing quote removes the pool from both dollar series, never from swap counts.
export function aggregate(rows: Row[], metric: number) {
  const bins = Array<number>(bucketCount).fill(0)
  const totals: [number, number, number] = [0, 0, 0]
  const split: [number, number] = [0, 0]
  const quoted = new Set<number>()
  let priced = 0
  for (const r of rows) {
    totals[2] += r.swaps
    if (r.lp !== null) {
      totals[0] += r.lp
      totals[1] += r.volume ?? 0
      priced++
      quoted.add(r.version)
    } else if (metric !== 2) continue
    split[r.version - 3]! += metric === 2 ? r.swaps : metric === 1 ? (r.volume ?? 0) : (r.lp ?? 0)
    for (const b of r.series) bins[b[0]]! += b[metric + 1]!
  }
  const total = totals[metric]!
  const peak = Math.max(...bins)
  const peakIndex = bins.indexOf(peak)
  return { bins, totals, total, priced, split, quoted, peak, peakIndex }
}
export function timeRange(d: Report, index: number) {
  const end = d.end - (bucketCount - 1 - index) * d.bucketSeconds
  return { start: Math.max(d.start, end - d.bucketSeconds + 1), end }
}

// Each row uses its own vertical scale. The columns share the same time axis.
export function activity(row: Row, d: Report) {
  const count = Math.ceil((d.end - d.start + 1) / d.bucketSeconds)
  const n = Math.max(1, Math.min(26, count))
  const values = Array<number>(n).fill(0)
  for (const entry of row.series) {
    const i = Math.floor(((entry[0] - bucketCount + count) * n) / count)
    values[i]! += entry[4]
  }
  const max = Math.max(...values)
  const step = 104 / n
  let bars = '',
    accent = ''
  for (let i = 0; i < n; i++) {
    const v = values[i]!
    const path =
      'M' + ((i + 0.5) * step).toFixed(1) + ' 25v-' + (v ? Math.max(3, Math.round((v / max) * 23)) : 1.5)
    if (v && v === max) accent += path
    else bars += path
  }
  return (
    '<svg class="activity-plot" viewBox="0 0 104 26" aria-hidden="true" fill="none" stroke-width="' +
    Math.min(6, step * 0.65) +
    '"><path d="' +
    bars +
    '" stroke="currentColor"/><path d="' +
    accent +
    '" stroke="var(--accent)"/></svg>'
  )
}
