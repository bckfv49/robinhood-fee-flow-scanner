import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { gunzipSync } from 'node:zlib'
import { evidence, summary, replay } from '../src/ranking.ts'
import type { Page } from '../src/model.ts'
import { windows } from '../src/model.ts'
import { contiguous } from '../web/history.ts'
import { aggregate, activity, timeRange } from '../web/market.ts'
import { crossings } from '../src/alerts.ts'
import { matches, decodeView, encodeView, defaultView, all } from '../web/selection.ts'
const pages: Page[] = JSON.parse(gunzipSync(readFileSync('data/mainnet.json.gz')).toString())
const page = pages.find((p) => p.swaps.length)!
const swap = page.swaps[0]!

test('drilldown respects the last indexed block even when the next block shares the timestamp', () => {
  const first = { ...page, start: 100, end: 100, swaps: [{ ...swap, block: page.to, time: 100 }] }
  const second = {
    ...first,
    from: page.to + 1,
    to: page.to + 1,
    swaps: [{ ...swap, block: page.to + 1, time: 100 }],
  }
  const report = summary([first], 60)
  assert.deepEqual(evidence([first, second], swap.pool, 60, report.end, report.block), first.swaps)
  assert.equal(evidence([first, second], swap.pool, 60, report.end).length, 2)
})

test('quote coverage excludes events from before the left boundary', () => {
  const all = pages.flatMap((p) => p.swaps)
  for (const seconds of [60, 300, 900, 3600]) {
    const r = summary(pages, seconds)
    const slice = all.filter((s) => s.time > r.end - seconds)
    assert.equal(r.unpriced, slice.filter((s) => s.lp === null).length)
    assert.equal(
      r.rows.reduce((n, row) => n + row.swaps, 0),
      slice.length,
    )
  }
})

test('pair search accepts display labels and reversed quotes', () => {
  const p = {
    ...page.pools[0]!,
    assets: [
      { address: '0x1234' as const, symbol: 'BTC' },
      { address: '0x5678' as const, symbol: 'USDG' },
    ] as (typeof page.pools)[number]['assets'],
  }
  for (const q of ['BTC / USDG', 'usdg:btc', 'btc USDG', 'USDG/BTC', '0x1234', 'btc', p.id])
    assert.ok(matches(p, q), q)
  assert.ok(!matches(p, 'BTC/BTC'))
  assert.ok(!matches(p, 'USDG/ETH'))
})
test('each transaction counts once per pool, even when it routes through two swaps', () => {
  const joint = {
    ...page,
    start: 0,
    end: 120,
    swaps: [
      { ...swap, time: 0, bps: 999 },
      { ...swap, time: 1, bps: 4 },
      { ...swap, time: 60, bps: 1 },
      { ...swap, time: 61, bps: 2 },
      { ...swap, time: 61, bps: 4 },
      { ...swap, time: 120, bps: 4, hash: '0x1234' as const },
    ],
  }
  const row = summary([joint], 60).rows[0]!
  assert.equal(row.swaps, 3)
  assert.equal(row.transactions, 2)
  assert.equal(row.largestTx, swap.hash)
  assert.equal(row.largestBps, 6)
  assert.equal(row.concentration, 60)
  assert.equal(row.bps, 10)
  assert.equal(row.previousBps, 5)
  assert.equal(row.series[0]![4], 6)
  assert.equal(row.series.at(-1)![4], 4)
  assert.equal(summary([{ ...joint, start: 1 }], 60).rows[0]!.previousBps, null)
  const zero = summary([{ ...joint, swaps: [{ ...swap, time: 120, bps: 0 }] }], 60).rows[0]!
  assert.equal(zero.concentration, null)
  assert.equal(zero.previousBps, 0)
  assert.equal(zero.largestTx, null)
})

test('recompute every row from individual logs for all four windows', () => {
  const source = pages.flatMap((p) => p.swaps)
  for (const window of windows) {
    const d = summary(pages, window)
    const current = source.filter((s) => s.time > d.end - window)
    assert.equal(d.rows.length, new Set(current.map((s) => s.pool)).size)
    for (const row of d.rows) {
      const swaps = current.filter((s) => s.pool === row.id)
      const tx = new Map<string, number>()
      for (const s of swaps) tx.set(s.hash, (tx.get(s.hash) ?? 0) + s.bps)
      const sum = (logs: typeof swaps) => logs.reduce((v, s) => v + s.bps, 0)
      const largest = Math.max(...tx.values())
      assert.equal(row.transactions, tx.size)
      assert.equal(row.largestBps, largest)
      assert.equal(row.bps, sum(swaps))
      assert.equal(row.swaps, swaps.length)
      assert.ok(
        Math.abs(row.series.reduce((n, b) => n + b[4], 0) - row.bps) <= Math.max(1, row.bps) * 1e-12,
      )
      if (row.previousBps !== null) {
        const prev = source.filter(
          (s) => s.pool === row.id && s.time <= d.end - window && s.time > d.end - 2 * window,
        )
        assert.equal(row.previousBps, sum(prev))
      }
    }
  }
})

test('an alert can exclude a yield driven by one transaction', () => {
  const row = { ...summary(pages, 300).rows[0]!, depth: 1000, concentration: 75 }
  const rule = { window: 300, minSwaps: 1, minBps: 0, minDepth: 1, newOnly: false, maxConcentration: 75 }
  assert.equal(crossings([row], rule, new Set(), 0).entered.length, 1)
  assert.equal(crossings([row], { ...rule, maxConcentration: 74 }, new Set(), 0).entered.length, 0)
  assert.equal(crossings([{ ...row, concentration: null }], rule, new Set(), 0).entered.length, 0)
})

test('screen links round trip and ignore invalid values', () => {
  const view = {
    ...defaultView(),
    version: 4,
    order: 'lp' as const,
    desc: false,
    query: 'ABC / E+F',
    filters: { ...all, minLP: 2.5, maxConcentration: 23, noHooks: true },
  }
  assert.deepEqual(decodeView(encodeView(view, 900, 2)), { view, seconds: 900, metric: 2 })
  assert.deepEqual(
    decodeView(
      new URLSearchParams(
        'seconds=50&metric=3&sort=constructor&minDepth=-1&minSwaps=0.5&minVolume=Infinity&maxConcentration=101&v=1',
      ),
    ),
    { view: defaultView(), seconds: 300, metric: 0 },
  )
})

test('a short live window retains individual seconds when an hour is selected', () => {
  const recent = {
    ...page,
    start: 100,
    end: 110,
    swaps: [100, 103, 110].map((time) => ({ ...swap, time })),
  }
  const d = summary([recent], 3600, true)
  assert.equal(d.bucketSeconds, 1)
  assert.deepEqual(
    d.rows[0]!.series.map((b) => b[0]),
    [49, 52, 59],
  )
  assert.equal(d.rows[0]!.swaps, 3)
  for (const window of windows) {
    const r = summary(pages, window, true)
    for (const row of r.rows) {
      const counts = new Map(row.series.map((b) => [b[0], b[3]]))
      for (const s of evidence(pages, row.id, window, r.end, r.block)) {
        const index = 59 - Math.floor((r.end - s.time) / r.bucketSeconds)
        assert.ok(index >= 0 && index < 60)
        counts.set(index, counts.get(index)! - 1)
      }
      assert.ok([...counts.values()].every((n) => n === 0))
    }
  }
})

test('only an ordered, recent, linked suffix can be restored', () => {
  const batches = pages.map((page, i) => ({ page, parent: pages[i - 1]?.hash }))
  const last = batches.at(-1)!.page
  const valid = (list: typeof batches) => contiguous(list, 0, last.to, last.end)
  assert.deepEqual(valid(batches), pages)
  assert.deepEqual(contiguous(batches, 0, last.to, last.end + 181), [])
  assert.deepEqual(contiguous(batches, 0, last.to - 1, last.end), [])
  assert.deepEqual(valid([...batches.slice(0, -2), batches.at(-1)!]), [last])
  assert.deepEqual(valid([...batches.slice(0, -1), { page: last, parent: undefined }]), [last])
  const bad = { ...page, swaps: [{ ...swap, depth: NaN }] }
  assert.deepEqual(contiguous([{ page: bad }], 0, bad.to, bad.end), [])
})
test('peak intervals, totals and pool activity reconcile with individual swaps', () => {
  for (const seconds of windows) {
    const d = replay(pages, seconds)
    const all = pages.flatMap((p) => p.swaps).filter((s) => s.time >= d.start)
    const pricedIds = new Set(d.rows.filter((r) => r.lp !== null).map((r) => r.id))
    for (const metric of [0, 1, 2]) {
      const a = aggregate(d.rows, metric)
      const { start, end } = timeRange(d, a.peakIndex)
      const value = (s: typeof swap) =>
        metric === 2 ? 1 : !pricedIds.has(s.pool) ? 0 : ((metric === 0 ? s.lp : s.volume) ?? 0)
      const exact = all.filter((s) => s.time >= start && s.time <= end).reduce((n, s) => n + value(s), 0)
      assert.ok(Math.abs(a.peak - exact) < 1e-6)
      assert.ok(Math.abs(a.total - all.reduce((n, s) => n + value(s), 0)) < 1e-6)
      assert.ok(Math.abs(a.total - a.split[0] - a.split[1]) < 1e-6)
    }
    for (const row of d.rows) assert.doesNotMatch(activity(row, d), /NaN|undefined|Infinity/)
  }
})
