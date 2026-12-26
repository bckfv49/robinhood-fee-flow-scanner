import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { Alerts, telegram } from '../src/alerts.ts'
import { Reader, Reorg, poolId } from '../src/chain.ts'
import { estimate } from '../src/math.ts'
import { reference, usdG, native, type Page, type Pool, type Rule } from '../src/model.ts'
import { rank, evidence } from '../src/ranking.ts'

const key = [native, usdG, 500, 10, native] as const
const pool: Pool = {
  version: 4,
  id: reference,
  fee: 500,
  assets: [
    { address: native, symbol: 'ETH' },
    { address: usdG, symbol: 'USDG' },
  ],
}
const trade = {
  amount0: -1000000000n,
  amount1: 999500000n,
  fee: 500,
  liquidity: 10n ** 12n,
  sqrtPriceX96: 2n ** 96n,
}
const close = (x: number, y: number) =>
  assert.ok(Math.abs(x - y) < 1e-8 * Math.max(1, Math.abs(y)), x + ' != ' + y)
const pages: Page[] = JSON.parse(gunzipSync(readFileSync('data/mainnet.json.gz')).toString())
const rows = rank(pages, 300)
const sample = rows.find((p) => p.depth !== null && p.bps > 0)!
const rule: Rule = {
  minBps: sample.bps,
  minDepth: sample.depth!,
  minSwaps: sample.swaps,
  newOnly: true,
  window: 300,
}

test('v4 key resolves the native/USDG reference', () => assert.equal(poolId(key), reference))
test('v4 uses the caller delta, actual dynamic fee and low 12 bits for token0', () => {
  const result = estimate({ ...pool, fee: 0x800000 }, trade, 100 + (150 << 12), null)!
  assert.equal(result.input, 0)
  assert.equal(result.protocol, 100)
  close(result.volume!, 1000)
  close(result.lp!, 0.4)
  close(result.depth!, 2e6 * (1 - 1 / Math.sqrt(1.01)))
  close(result.bps, (result.lp! / result.depth!) * 10000)
})
test('v4 token1 input uses upper bits, protocol-only fee can leave zero', () => {
  const result = estimate(pool, { ...trade, amount0: 9n, amount1: -10n }, 100 + (500 << 12), null)!
  assert.equal(result.input, 1)
  assert.equal(result.lp, 0)
})
test('a later v4 protocol fee cannot erase earlier zero-fee swaps from a larger scan', () => {
  const zero = { ...pool, fee: 0 }
  for (const swap of [
    { ...trade, fee: 0 },
    { ...trade, fee: 0, amount0: 999500000n, amount1: -1000000000n },
  ]) {
    const before = estimate(zero, swap, 0, null)!
    assert.equal(before.volume, 1000)
    assert.equal(before.lp, 0)
    assert.deepEqual(estimate(zero, swap, 4097, null), before)
  }
})
test('v3 uses the opposite sign, per-side divisors, and the pool fee', () => {
  const v3 = { ...pool, version: 3 as const, fee: 3000 }
  const out = estimate(v3, trade, 4 + 16 * 6, null)!
  assert.equal(out.input, 1)
  assert.equal(out.protocol, 500)
  close(out.lp!, 999.5 * 0.0025)
  const other = estimate(v3, { ...trade, amount0: 1000000000n, amount1: -999500000n }, 4 + 16 * 6, null)!
  close(other.lp!, 2.25)
})
test('different quote decimals and price scale cancel in the ratio', () => {
  const moved = { ...trade, sqrtPriceX96: 2n ** 97n, liquidity: 2n * trade.liquidity }
  const result = estimate(pool, moved, 0, 1800)!
  close(result.volume!, 4000)
  close(result.bps, estimate(pool, trade, 0, 1800)!.bps)
})
test('missing quote preserves density and prevents made-up dollars', () => {
  const result = estimate(
    { ...pool, assets: [pool.assets[0], { address: '0x1234', symbol: 'USDG' }] },
    trade,
    0,
    null,
  )!
  assert.equal(result.lp, null)
  assert.equal(result.volume, null)
  assert.ok(result.bps > 0)
})
test('zero liquidity, inconsistent signs and impossible protocol rates are excluded', () => {
  assert.equal(estimate(pool, { ...trade, liquidity: 0n }, 0, null), null)
  assert.equal(estimate(pool, { ...trade, amount1: -500n }, 0, null), null)
  assert.equal(estimate(pool, trade, 510, null), null)
})
test('recorded batches are contiguous, ordered and contain no repeated logs', () => {
  const seen = new Set<string>()
  for (const [i, p] of pages.entries()) {
    if (i) assert.equal(pages[i - 1]!.to + 1, p.from)
    const ids = new Set(p.pools.map((r) => r.id))
    assert.equal(p.swaps.filter((s) => s.lp === null).length, p.unpriced)
    for (const s of p.swaps) {
      assert.ok(
        ids.has(s.pool) && s.block >= p.from && s.block <= p.to && s.time >= p.start && s.time <= p.end,
      )
      const unique = s.block + ':' + s.log
      assert.ok(!seen.has(unique))
      seen.add(unique)
      assert.ok(Number.isFinite(s.bps) && s.bps >= 0)
      if (s.depth !== null) close(s.bps, (10000 * s.lp!) / s.depth)
    }
  }
  assert.ok(rows.some((r) => r.version === 3) && rows.some((r) => r.version === 4))
})
test('a rolling window is open on the left and closed on the right', () => {
  const p = pages[0]!,
    s = p.swaps[0]!
  const window = { ...p, start: 0, end: 61, swaps: [1, 2, 61].map((time) => ({ ...s, time })) }
  const [one] = rank([window], 60)
  assert.equal(one?.swaps, 2)
  assert.deepEqual(
    one?.series.map((b) => b[0]),
    [0, 59],
  )
  assert.deepEqual(
    evidence([window], s.pool, 60, 61).map((e) => e.time),
    [61, 2],
  )
})
test('table, chart buckets and drilldown reconcile for both protocols', () => {
  for (const r of rows) {
    const events = evidence(pages, r.id, 300, pages.at(-1)!.end)
    assert.equal(events.length, r.swaps)
    assert.equal(
      r.series.reduce((n, b) => n + b[3], 0),
      r.swaps,
    )
    close(
      events.reduce((n, s) => n + s.bps, 0),
      r.bps,
    )
    if (r.lp !== null)
      close(
        r.series.reduce((n, b) => n + b[1], 0),
        r.lp,
      )
  }
  assert.ok(rows.every((r, i) => i === 0 || rows[i - 1]!.bps >= r.bps))
})
test('baseline, new pools only, crossing, cooldown and rearming', () => {
  const a = new Alerts(),
    active = { ...sample, created: 8 }
  a.update([active], rule, 10, 5)
  assert.equal(a.history.length, 0)
  a.update([], rule, 11, 5)
  a.update([{ ...active, created: 4 }], rule, 12, 5)
  a.update([active], rule, 13, 5)
  a.update([active], rule, 14, 5)
  assert.equal(a.history.length, 1)
  a.update([], rule, 15, 5)
  a.update([active], rule, 16, 5)
  assert.equal(a.history.length, 1)
  a.update([], rule, 1814, 5)
  a.update([active], rule, 1815, 5)
  assert.equal(a.history.length, 2)
})
test('Telegram accepts only an acknowledged send, without using the network', async () => {
  await telegram('example', 'dummy', '42', async (url, options) => {
    assert.equal(String(url), 'https://api.telegram.org/botdummy/sendMessage')
    assert.equal(JSON.parse(String(options?.body)).chat_id, '42')
    return Response.json({ ok: true })
  })
  await assert.rejects(telegram('x', 'dummy', '42', async () => Response.json({ ok: false })))
})
test('a changed parent hash stops ingestion before logs are fetched', async () => {
  const reader = new Reader()
  reader.header = async () => ({ hash: reference, time: 1, parent: reference })
  await assert.rejects(reader.scan(1, 2, '0x00'), Reorg)
})
