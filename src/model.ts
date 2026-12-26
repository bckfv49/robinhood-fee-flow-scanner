export type Hex = `0x${string}`
export type Version = 3 | 4

export interface Asset {
  address: Hex
  symbol: string
}

export interface Pool {
  id: Hex
  version: Version
  assets: [Asset, Asset]
  fee: number
  hook?: Hex
  created?: number
}

export interface Swap {
  pool: Hex
  time: number
  block: number
  hash: Hex
  log: number
  input: 0 | 1
  fee: number
  protocol: number
  volume: number | null
  lp: number | null
  depth: number | null
  bps: number
}

export interface Page {
  parent?: Hex
  from: number
  to: number
  start: number
  end: number
  hash: Hex
  pools: Pool[]
  swaps: Swap[]
  excluded: number
  unpriced: number
  eth: number | null
}

export const usdG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168'
export const weth = '0x0bd7d308f8e1639fab988df18a8011f41eacad73'
export const native = '0x0000000000000000000000000000000000000000'
export const reference = '0x387bf619da4d3fb62bb276482693dba1b9b3520f573cabdfe033384a24125982'
export const factory = '0x1f7d7550b1b028f7571e69a784071f0205fd2efa'
export const manager = '0x8366a39cc670b4001a1121b8f6a443a643e40951'
export const explorer = 'https://robinhoodchain.blockscout.com'
export const windows = [60, 300, 900, 3600] as const
export const bucketCount = 60
// Two complete windows plus slack for report lookups while a new batch arrives.
export const historySeconds = 2 * Math.max(...windows) + 120
export const short = (s: string) => s.slice(0, 6) + '…' + s.slice(-4)
export const name = (p: Pool) => p.assets.map((a) => a.symbol).join(' / ')
export const dynamic = 0x800000

export interface Row extends Pool {
  swaps: number
  lp: number | null
  volume: number | null
  depth: number | null
  bps: number
  last: number
  lastFee: number
  transactions: number
  largestTx: Hex | null
  largestBps: number
  concentration: number | null
  previousBps: number | null
  // Sparse [bucket, fees, volume, swaps, yield in bp] entries keep the API small.
  series: [number, number, number, number, number][]
}
export interface Rule {
  minSwaps: number
  minDepth: number
  minBps: number
  window: number
  newOnly: boolean
  maxConcentration?: number
}
export const defaultRule: Rule = { minBps: 5, minDepth: 1000, minSwaps: 5, window: 300, newOnly: true }
export interface Hit {
  time: number
  id: Hex
  pair: string
  bps: number
  version: Version
}

export interface Report {
  archived?: boolean
  opening?: 'connecting' | 'retrying' | 'offline'
  webRpc?: string
  mode: 'replay' | 'live' | 'syncing' | 'stale'
  telegram: boolean
  rule: Rule
  hits: Hit[]
  rows: Row[]
  start: number
  end: number
  block: number
  blockHash: Hex | null
  availableSeconds: number
  bucketSeconds: number
  from: number
  seconds: number
  excluded: number
  unpriced: number
  eth: number | null
}
