import { native, windows, type Pool, type Report, type Row } from '../src/model.ts'

const textIndex = new WeakMap<Pool, [string, string][]>()
// Accept copied pair labels, either token order and exact contract fragments.
function search(input: string) {
  const term = input.trim().toLowerCase()
  if (!term) return
  const parts = term.split(/[\s/,:]+/).filter(Boolean)
  const [a, b] = parts
  return (pool: Pool) => {
    let fields = textIndex.get(pool)
    if (!fields) {
      fields = pool.assets.map((asset) => [asset.symbol.toLowerCase(), asset.address.toLowerCase()])
      textIndex.set(pool, fields)
    }
    const contains = (i: number, text: string) =>
      fields[i]![0].includes(text) || fields[i]![1].includes(text)
    if (parts.length === 2 && a && b) {
      return (contains(0, a) && contains(1, b)) || (contains(0, b) && contains(1, a))
    }
    return pool.id.includes(term) || contains(0, term) || contains(1, term)
  }
}
export function matches(pool: Pool, input: string) {
  return search(input)?.(pool) ?? true
}

export const columns = {
  volume: 'Volume',
  depth: 'Active depth',
  swaps: 'Swaps',
  lp: 'LP fees',
  concentration: 'Top tx',
  bps: 'Fee yield',
}
export type Key = keyof typeof columns
export const keys = Object.keys(columns) as Key[]
export const isPoolId = (id: string) => /^0x(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id)
export const all = {
  minDepth: 0,
  minSwaps: 0,
  minBps: 0,
  minVolume: 0,
  minLP: 0,
  minTransactions: 0,
  maxConcentration: 100,
  newOnly: false,
  noHooks: false,
}
export type Filters = typeof all
export const presets: Record<string, Filters> = {
  'Active pools': { ...all, minDepth: 1000, minSwaps: 3 },
  'Broad activity': { ...all, minDepth: 1000, minTransactions: 8, maxConcentration: 40 },
  'New pools': { ...all, newOnly: true },
  'All pools': all,
}
export function defaultView(watch = false) {
  return {
    version: 0,
    page: 0,
    order: 'bps' as Key,
    desc: true,
    query: '',
    filters: watch ? all : presets['Active pools']!,
  }
}
export type View = ReturnType<typeof defaultView>
export function filtered(report: Report, v: View, pins?: Set<string>) {
  const f = v.filters
  const match = search(v.query)
  return report.rows.filter(
    (r) =>
      (!pins || pins.has(r.id)) &&
      (!v.version || r.version === v.version) &&
      (!f.newOnly || (r.created !== undefined && r.created >= report.from)) &&
      (!f.noHooks || !r.hook || r.hook === native) &&
      r.bps >= f.minBps &&
      r.swaps >= f.minSwaps &&
      r.transactions >= f.minTransactions &&
      (!f.minDepth || (r.depth !== null && r.depth >= f.minDepth)) &&
      (!f.minVolume || (r.volume !== null && r.volume >= f.minVolume)) &&
      (!f.minLP || (r.lp !== null && r.lp >= f.minLP)) &&
      (f.maxConcentration === 100 ||
        (r.concentration !== null && r.concentration <= f.maxConcentration)) &&
      (!match || match(r)),
  )
}
export function select(report: Report, v: View, pins?: Set<string>) {
  const rows = filtered(report, v, pins)
  return rows.sort((a, b) => {
    const x = a[v.order],
      y = b[v.order]
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1
    return (v.desc ? y - x : x - y) || b.swaps - a.swaps || a.id.localeCompare(b.id)
  })
}
export const fields = Object.keys(all) as (keyof Filters)[]
export const filterCount = (filters: Filters) => fields.filter((k) => filters[k] !== all[k]).length
export function presetOf(filters: Filters) {
  return Object.keys(presets).find((p) => fields.every((k) => presets[p]![k] === filters[k])) ?? ''
}

export function encodeView(v: View, seconds: number, metric: number) {
  const params = new URLSearchParams({ seconds: String(seconds) })
  if (metric) params.set('metric', String(metric))
  if (v.query) params.set('q', v.query)
  if (v.version) params.set('v', String(v.version))
  if (v.order !== 'bps') params.set('sort', v.order)
  if (!v.desc) params.set('asc', '1')
  for (const key of fields)
    if (v.filters[key] !== presets['Active pools']![key]) params.set(key, String(+v.filters[key]))
  return params
}
export function decodeView(params: URLSearchParams) {
  const v = defaultView()
  const seconds = windows.find((s) => s === Number(params.get('seconds'))) ?? 300
  const metric = [0, 1, 2].find((n) => n === Number(params.get('metric'))) ?? 0
  v.query = params.get('q')?.slice(0, 96) ?? ''
  v.version = [3, 4].find((n) => n === Number(params.get('v'))) ?? 0
  v.order = keys.find((k) => k === params.get('sort')) ?? 'bps'
  v.desc = params.get('asc') !== '1'
  v.filters = { ...v.filters }
  for (const key of fields) {
    if (!params.has(key)) continue
    const n = Number(params.get(key))
    if (key === 'noHooks' || key === 'newOnly') {
      v.filters[key] = n === 1
      continue
    }
    if ((key === 'minTransactions' || key === 'minSwaps') && !Number.isInteger(n)) continue
    if (Number.isFinite(n) && n >= 0 && n <= (key === 'maxConcentration' ? 100 : 1e9)) v.filters[key] = n
  }
  return { view: v, seconds, metric }
}
export function delta(r: Row) {
  return r.previousBps === null ? null : r.bps - r.previousBps
}
