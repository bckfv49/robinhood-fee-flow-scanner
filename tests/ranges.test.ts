import assert from 'node:assert/strict'
import test from 'node:test'
import { firstBlock, savedRange } from '../scripts/ranges.ts'

test('a recording can start at block one but never at zero', () => {
  assert.equal(firstBlock(10, 10), 1)
  assert.equal(firstBlock(10, 1), 10)
  for (const count of [0, -1, 1.5, 11, Infinity]) assert.throws(() => firstBlock(10, count))
})

test('archive reuse covers the extra second across a gap between blocks', () => {
  const saved = [
    { start: 1, end: 90 },
    { start: 91, end: 99 },
    { start: 101, end: 200 },
    { start: 201, end: 3600 },
  ]
  const latest = 3700
  const seconds = 3601
  const suffix = savedRange(saved, latest - seconds + 1)
  assert.deepEqual(suffix, saved.slice(1))
  assert.ok(latest - suffix[0]!.start + 1 >= seconds)
  assert.deepEqual(savedRange(saved, 101), saved.slice(2))
  assert.deepEqual(savedRange(saved, 0), saved)
})
