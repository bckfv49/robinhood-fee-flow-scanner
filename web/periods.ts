import type { Asset, Report, Row } from '../src/model.ts'

type Shared = Pick<Row, 'id' | 'version' | 'fee' | 'last' | 'lastFee' | 'depth'>
type Values = Omit<Row, keyof Shared | 'assets'>
interface Group {
  shared: Shared
  pair: [number, number]
  rows: [period: number, position: number, values: Values][]
}

// Keep the four windows of each pool together so gzip can reuse repeated
// transaction hashes, totals and chart data even when the rankings differ.
export function packPeriods(reports: Report[]) {
  const assets: Asset[] = []
  const indices = new Map<string, number>()
  function assetIndex(asset: Asset) {
    const key = JSON.stringify(asset)
    const index = indices.get(key)
    if (index !== undefined) return index
    const next = assets.push(asset) - 1
    indices.set(key, next)
    return next
  }

  const groups = new Map<string, Group>()
  const headers = reports.map(({ rows, ...header }, period) => {
    rows.forEach((row, position) => {
      // Only group exact matches. In particular, a wider window may
      // include the pool's creation block where a shorter one doesn't.
      const {
        id,
        version,
        fee,
        last,
        lastFee,
        depth,
        assets: [a, b],
        ...values
      } = row
      const shared = { id, version, fee, last, lastFee, depth }
      const pair: Group['pair'] = [assetIndex(a), assetIndex(b)]
      const key = JSON.stringify([shared, pair])
      let group = groups.get(key)
      if (!group) {
        group = { shared, pair, rows: [] }
        groups.set(key, group)
      }
      group.rows.push([period, position, values])
    })
    return header
  })
  return { headers, assets, groups: [...groups.values()] }
}

export function unpackPeriods(data: ReturnType<typeof packPeriods>): Report[] {
  const reports: Report[] = data.headers.map((header) => ({ ...header, rows: [] }))
  for (const {
    shared,
    pair: [a, b],
    rows,
  } of data.groups) {
    const assets: Row['assets'] = [data.assets[a]!, data.assets[b]!]
    for (const [period, position, values] of rows) {
      reports[period]!.rows[position] = { ...shared, assets, ...values }
    }
  }
  return reports
}
