import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { gunzipSync, gzipSync } from 'node:zlib'
import { windows, type Page, type Report, type Row } from '../src/model.ts'
import { replay } from '../src/ranking.ts'
import { packPeriods, unpackPeriods } from '../web/periods.ts'

const pages: Page[] = JSON.parse(gunzipSync(readFileSync('data/mainnet.json.gz')).toString())

test('all four recorded reports survive packing and JSON without changing values or row order', () => {
  const reports = windows.map((seconds) => ({ ...replay(pages, seconds), archived: true }))
  const original = JSON.stringify(reports)
  const packed = JSON.stringify(packPeriods(reports))
  assert.deepEqual(unpackPeriods(JSON.parse(packed)), reports)
  assert.equal(JSON.stringify(reports), original)
  assert.ok(gzipSync(packed).length < gzipSync(original).length)
})

test('the same pool can have different metadata and coverage in different periods', () => {
  const report = replay(pages, 60)
  const row = report.rows[0]!
  const changed: Row = {
    ...row,
    assets: [{ ...row.assets[0], symbol: 'TOKEN' }, row.assets[1]],
    depth: null,
  }
  const reports: Report[] = [
    { ...report, rows: [row] },
    { ...report, seconds: 300, rows: [] },
    { ...report, seconds: 900, rows: [{ ...row, created: report.from, previousBps: null }] },
    { ...report, seconds: 3600, rows: [changed] },
  ]
  assert.deepEqual(unpackPeriods(JSON.parse(JSON.stringify(packPeriods(reports)))), reports)
})
