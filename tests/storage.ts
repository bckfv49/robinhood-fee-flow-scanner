import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import { storage } from '../src/storage.ts'
import type { Page, Hex } from '../src/model.ts'

const { TEST_DATABASE_URL: db, TEST_REDIS_URL: cache } = process.env
if (!db || !cache || !new URL(db).pathname.endsWith('_test'))
  throw Error('Use an isolated database ending in _test and a test Redis instance')
const store = await storage(db, cache)
try {
  const id: Hex = `0x${randomBytes(20).toString('hex')}`
  assert.ok(await store.claim(id))
  assert.equal(await store.claim(id), false)
  await store.release(id)
  const source: Page[] = JSON.parse(gunzipSync(await readFile('data/mainnet.json.gz')).toString())
  const offset = Math.floor(Date.now() / 1000) - source[1]!.end
  const pages = source
    .slice(0, 2)
    .map((p) => ({
      ...p,
      start: p.start + offset,
      end: p.end + offset,
      swaps: p.swaps.map((s) => ({ ...s, time: s.time + offset })),
    }))
  for (const page of pages) await store.save(page)
  await store.save(pages[1]!)
  assert.deepEqual(await store.restore(), pages)
  await store.save(pages[0]!)
  assert.deepEqual(await store.restore(), [pages[0]])
  console.log('TimescaleDB replay, rollback, restore and Redis deduplication passed')
} finally {
  await store.close()
}
