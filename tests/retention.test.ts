import assert from 'node:assert/strict'
import test from 'node:test'
import { retentionDays } from '../src/storage.ts'

test('retention is opt-in and only accepts whole positive days', () => {
  for (const raw of [undefined, '', '  ']) assert.equal(retentionDays(raw), undefined)
  assert.equal(retentionDays(' 30 '), 30)
  assert.equal(retentionDays('1'), 1)
  for (const raw of ['0', '-5', '1.5', '1e3', '7 days', 'Infinity', '2147483648'])
    assert.throws(() => retentionDays(raw), /RETENTION_DAYS/)
})
