import { native, usdG, weth, type Pool, type Swap } from './model.ts'

const Q96 = 2 ** 96
// Sum of the two token amounts at the current price over [P/1.01, P*1.01].
export const band = 2 * (1 - 1 / Math.sqrt(1.01))

export interface Trade {
  amount0: bigint
  amount1: bigint
  sqrtPriceX96: bigint
  liquidity: bigint
  fee?: number
}

export function estimate(pool: Pool, trade: Trade, packed: number, eth: number | null) {
  // v3 emits pool deltas. v4 emits the caller's BalanceDelta.
  const sign = pool.version === 3 ? 1n : -1n
  const amounts = [sign * trade.amount0, sign * trade.amount1] as const
  const input: Swap['input'] = amounts[0] > 0n ? 0 : 1
  const fee = pool.version === 3 ? pool.fee : trade.fee
  if (
    fee === undefined ||
    fee < 0 ||
    fee > 1e6 ||
    amounts[input] <= 0n ||
    amounts[1 - input]! > 0n ||
    trade.sqrtPriceX96 <= 0n ||
    trade.liquidity <= 0n
  )
    return null
  const v3 = pool.version === 3
  const cut = v3 ? (packed >> (4 * input)) & 15 : (packed >> (12 * input)) & 4095
  // A v4 Swap emits the total fee at execution. A zero fee rules out any
  // protocol cut, even if the pool enabled one later in the same scan.
  const protocol = v3 && cut ? fee / cut : fee === 0 ? 0 : cut
  if (protocol > fee) return null

  // Keep the price and liquidity in raw token units. Decimals cancel for the ratio.
  const root = Number(trade.sqrtPriceX96) / Q96
  const virtual = [Number(trade.liquidity) / root, Number(trade.liquidity) * root] as const
  const turnover = Number(amounts[input]) / virtual[input]
  const rate = (fee - protocol) / 1e6
  const bps = (1e4 * turnover * rate) / band
  const quote = pool.assets.findIndex((a) => a.address === usdG)
  const gas = pool.assets.findIndex((a) => a.address === native || a.address === weth)
  const value =
    quote >= 0 ? virtual[quote]! / 1e6 : gas >= 0 && eth !== null ? (virtual[gas]! / 1e18) * eth : null
  const volume = value === null ? null : value * turnover
  return {
    input,
    fee,
    protocol,
    bps,
    volume,
    lp: volume === null ? null : volume * rate,
    depth: value === null ? null : value * band,
  }
}
