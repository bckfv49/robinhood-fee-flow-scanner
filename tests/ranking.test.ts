import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { gunzipSync } from 'node:zlib'
import { toHex } from 'viem'
import type { Page } from '../src/model.ts'
import { rank, replay } from '../src/ranking.ts'
import { chart } from '../web/comparison.ts'

const pages: Page[] = JSON.parse(gunzipSync(readFileSync('data/mainnet.json.gz')).toString())
const sample = pages.find((p) => p.swaps.length)!
const swap = { ...sample.swaps[0]!, lp: 2, volume: 5, bps: 3, log: 0 }
const page = {
  ...sample,
  from: 1,
  to: 5,
  start: 1,
  end: 60,
  swaps: [1, 3, 2, 1].map((time, i) => ({
    ...swap,
    time,
    block: i + 1,
    hash: toHex(i + 1, { size: 32 }),
  })),
}

test('out-of-order block timestamps merge into sorted buckets without reordering transactions', () => {
  const row = rank([page], 60)[0]!
  assert.deepEqual(row.series, [
    [0, 4, 10, 2, 6],
    [1, 2, 5, 1, 3],
    [2, 2, 5, 1, 3],
  ])
  assert.equal(row.transactions, 4)
  assert.equal(row.largestTx, page.swaps[0]!.hash)
})

test('one missing quote clears all dollar buckets but keeps counts and yield', () => {
  const swaps = page.swaps.map((s, i) => (i === 1 ? { ...s, lp: null, volume: null } : s))
  const row = replay([{ ...page, swaps }], 60).rows[0]!
  assert.equal(row.lp, null)
  assert.equal(row.volume, null)
  assert.deepEqual(row.series, [
    [0, 0, 0, 2, 6],
    [1, 0, 0, 1, 3],
    [2, 0, 0, 1, 3],
  ])
})

test('comparison sums duplicate bucket entries and labels the inclusive UTC interval', () => {
  const report = replay([page], 60)
  const row = report.rows[0]!
  row.series = [
    [0, 2, 5, 1, 3],
    [0, 6, 15, 3, 9],
  ]
  const plot = chart([row], report, 3)
  assert.match(plot, /<div>4<\/div>/)
  assert.match(plot, /<span>00:00:01 UTC<\/span><span>00:01:00 UTC<\/span>/)
})
