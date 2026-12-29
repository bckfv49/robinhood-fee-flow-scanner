import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { gunzipSync } from 'node:zlib'
import { Alerts, alertDelivery } from '../src/alerts.ts'
import { rank } from '../src/ranking.ts'

const rows = rank(JSON.parse(gunzipSync(readFileSync('data/mainnet.json.gz')).toString()), 300)
const db = { claim: async () => true, release: async () => {} }

function queued(count: number) {
  const { pending } = new Alerts()
  for (const row of rows.slice(0, count))
    pending.set(row.id, { row, time: Math.floor(Date.now() / 1000) })
  assert.equal(pending.size, count)
  return pending
}

test('a burst drains in paced batches without another block or overlapping sends', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = queued(7)
  const ids = [...pending.keys()]
  const sent: string[] = []
  const delivery = alertDelivery(
    () => pending,
    db,
    async (row) => {
      sent.push(row.id)
    },
    t.signal,
  )
  delivery.schedule()
  delivery.schedule()
  await delivery.inFlight()
  assert.deepEqual(sent, ids.slice(0, 3))
  delivery.schedule()
  t.mock.timers.tick(1499)
  await delivery.inFlight()
  assert.equal(sent.length, 3)
  t.mock.timers.tick(1)
  await delivery.inFlight()
  assert.deepEqual(sent, ids.slice(0, 6))
  t.mock.timers.tick(1500)
  await delivery.inFlight()
  assert.deepEqual(sent, ids)
  assert.equal(pending.size, 0)
})

test('a failed send and Redis release do not interrupt later alerts or leak errors', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const errors = t.mock.method(console, 'error', () => {})
  const pending = queued(4)
  const ids = [...pending.keys()]
  const attempts: string[] = []
  const release = t.mock.fn(async () => {
    throw Error('private Redis URL')
  })
  const delivery = alertDelivery(
    () => pending,
    { ...db, release },
    async (row) => {
      attempts.push(row.id)
      if (attempts.length === 1) throw Error('private Telegram URL')
    },
    t.signal,
  )
  delivery.schedule()
  await delivery.inFlight()
  assert.deepEqual(attempts, ids.slice(0, 3))
  assert.deepEqual([...pending.keys()], [ids[3], ids[0]])
  assert.equal(release.mock.callCount(), 1)
  assert.equal(errors.mock.callCount(), 2)
  assert.doesNotMatch(JSON.stringify(errors.mock.calls.map((c) => c.arguments)), /private/)
  t.mock.timers.tick(1500)
  await delivery.inFlight()
  assert.deepEqual(attempts, [...ids, ids[0]])
  assert.equal(pending.size, 0)
})

test('shutdown releases an unfinished claim without starting another send', async (t) => {
  const pending = queued(4)
  const stop = new AbortController()
  const claim = t.mock.fn(db.claim)
  const release = t.mock.fn(db.release)
  const send = t.mock.fn(async () => {})
  const delivery = alertDelivery(() => pending, { claim, release }, send, stop.signal)
  delivery.schedule()
  stop.abort()
  await delivery.inFlight()
  delivery.schedule()
  assert.equal(claim.mock.callCount(), 1)
  assert.equal(release.mock.callCount(), 1)
  assert.equal(send.mock.callCount(), 0)
})

test('retries still expire after five minutes when the chain stalls', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  const pending = queued(4)
  const send = t.mock.fn(async () => {})
  const delivery = alertDelivery(() => pending, db, send, t.signal)
  delivery.schedule()
  await delivery.inFlight()
  t.mock.timers.tick(301000)
  await delivery.inFlight()
  assert.equal(send.mock.callCount(), 3)
  assert.equal(pending.size, 0)
})
