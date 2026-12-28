import assert from 'node:assert/strict'
import test from 'node:test'
import { gzipSync } from 'node:zlib'
import { type Hex, type Page } from '../src/model.ts'
import type { HistoryStore, Batch } from '../web/history.ts'
import { Reorg } from '../src/chain.ts'
import { BrowserFeed, confirmations, endpoints } from '../web/feed.ts'

const hex = (n: number) => ('0x' + n.toString(16).padStart(64, '0')) as Hex
function scenario(storage?: HistoryStore, connect?: (url: string) => Promise<void>) {
  const state = { height: 1000, down: false, fork: false, scanFailure: false, time: (n: number) => n }
  const reads: string[] = []
  const calls: [number, number, string | undefined][] = []
  const feed = new BrowserFeed(
    (url) => ({
      async connect() {
        reads.push(url)
        if (state.down) throw Error('offline')
        await connect?.(url)
      },
      async header(n) {
        return { time: state.time(n), hash: hex(n), parent: hex(n - 1) }
      },
      async height() {
        if (state.down) throw Error('offline')
        return state.height + confirmations
      },
      async scan(from, to, parent) {
        calls.push([from, to, parent])
        if (state.fork) throw new Reorg()
        if (state.scanFailure) throw Error('Could not fetch logs')
        const page: Page = {
          from,
          to,
          hash: hex(to),
          start: state.time(from),
          end: state.time(to),
          eth: 2500,
          swaps: [],
          pools: [],
          excluded: 0,
          unpriced: 0,
        }
        return page
      },
    }),
    storage,
  )
  return { state, reads, calls, feed }
}

test('browser scans never overlap and request a contiguous range behind the tip', async () => {
  const { feed, state, calls, reads } = scenario()
  assert.equal(feed.report(300, true).mode, 'syncing')
  await Promise.all([feed.update(), feed.update(), feed.update()])
  const first = feed.report(300, true, 1002)
  assert.equal(first.mode, 'live')
  assert.equal(first.block, 1000)
  assert.equal(first.availableSeconds, 96)
  state.height += 112
  await feed.update()
  assert.deepEqual(calls, [
    [905, 1000, undefined],
    [1001, 1112, hex(1000)],
  ])
  assert.equal(reads.length, 1)
  assert.deepEqual(feed.swaps('0x01', first), [])
  assert.equal(feed.report(300, false, 1112).mode, 'stale')
  assert.equal(feed.report(300, true, 1200).mode, 'syncing')
})

function history(age: number) {
  const tip = 147100000
  const now = Math.floor(Date.now() / 1000) - 3
  const last = tip - age * 8
  const time = (n: number) => now - Math.floor((tip - n) / 8)
  const page: Page = {
    from: last - 28800,
    to: last,
    hash: hex(last),
    start: time(last - 28800),
    end: time(last),
    eth: 2500,
    swaps: [],
    pools: [],
    excluded: 0,
    unpriced: 0,
  }
  return { tip, now, last, time, page }
}

test('a verified cached hour catches up two minutes in one scan without a partial report', async () => {
  const { tip, now, last, time, page } = history(120)
  const saved: Batch[] = []
  const { feed, state, calls } = scenario({
    async load() {
      return [{ page }]
    },
    async save(batch) {
      saved.push(batch)
    },
  })
  state.time = time
  state.height = tip
  await Promise.all([feed.preload(), feed.update()])
  assert.deepEqual(calls, [[last + 1, tip, page.hash]])
  assert.equal(saved.length, 1)
  assert.equal(saved[0]!.parent, page.hash)
  for (const seconds of [60, 300, 900, 3600]) {
    const report = feed.report(seconds, true, now)
    assert.equal(report.block, tip)
    assert.equal(report.mode, 'live')
    assert.equal(report.end - report.start + 1, seconds)
  }
})

test('a complete hour can bridge a five-minute absence only after verifying the saved head', async (t) => {
  const { tip, last, now, time, page } = history(300)
  const requests = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('Unexpected archive request')
  })
  for (const valid of [true, false]) {
    const { feed, state, calls } = scenario({
      async load() {
        return [{ page: valid ? page : { ...page, hash: hex(0) } }]
      },
      async save() {},
    })
    state.height = tip
    state.time = time
    await Promise.all([feed.preload(last - 10000), feed.update()])
    const report = feed.report(3600, true, now)
    assert.equal(report.mode, 'live')
    if (valid) {
      assert.deepEqual(calls, [[last + 1, tip, page.hash]])
      assert.equal(report.end - report.start + 1, 3600)
    } else {
      assert.deepEqual(calls, [[tip - 2799, tip, undefined]])
      assert.equal(report.availableSeconds, 350)
    }
  }
  assert.equal(requests.mock.callCount(), 0)
})

test('an old archive starts with a full five minutes and falls back to small scans on failure', async (t) => {
  const { tip, now, last, time, page } = history(720)
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(gzipSync(JSON.stringify([{ ...page, parent: hex(page.from - 1) }]))),
  )
  for (const fail of [false, true]) {
    const { feed, state, calls } = scenario()
    state.time = time
    state.height = tip
    state.scanFailure = fail
    await feed.preload(last)
    await feed.update()
    assert.deepEqual(calls, [[tip - 2799, tip, undefined]])
    if (fail) {
      state.scanFailure = false
      await feed.update()
      assert.deepEqual(calls[1], [tip - 47, tip, undefined])
    } else {
      const report = feed.report(300, true, now)
      assert.equal(report.mode, 'live')
      assert.equal(report.end - report.start + 1, 300)
      assert.equal(report.availableSeconds, 350)
    }
  }
})

test('a failed 1800-block resume keeps the verified tip and retries a smaller range', async () => {
  const { feed, state, calls } = scenario()
  await feed.update()
  state.height += 1800
  state.scanFailure = true
  assert.equal(await feed.update(), 1500)
  assert.deepEqual(calls[1], [1001, 2800, hex(1000)])
  assert.equal(feed.report(300, true).block, 1000)
  state.scanFailure = false
  assert.equal(await feed.update(), 3000)
  assert.deepEqual(calls[2], [1001, 1072, hex(1000)])
  assert.equal(feed.report(300, true).block, 1072)
})

test('a late primary cannot displace the verified backup or duplicate the first scan', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let release!: () => void
  const slow = new Promise<void>((resolve) => {
    release = resolve
  })
  const { feed, state, calls, reads } = scenario(undefined, async (url) => {
    if (url === endpoints[0]) await slow
  })
  const pending = feed.update()
  assert.deepEqual(reads, [endpoints[0]])
  t.mock.timers.tick(249)
  assert.deepEqual(reads, [endpoints[0]])
  t.mock.timers.tick(1)
  await pending
  assert.equal(feed.report(60, true, 1000).webRpc, 'Robinhood')
  release()
  state.height += 40
  await feed.update()
  assert.deepEqual(reads, [...endpoints])
  assert.equal(feed.report(60, true, 1040).webRpc, 'Robinhood')
  assert.deepEqual(calls, [
    [905, 1000, undefined],
    [1001, 1040, hex(1000)],
  ])
})

test('a failed chain check cannot win with a fast height response', async () => {
  const { feed, calls, reads } = scenario(undefined, async (url) => {
    if (url === endpoints[0]) throw Error('Wrong chain')
  })
  await feed.update()
  assert.deepEqual(reads, [...endpoints])
  assert.equal(feed.report(60, true, 1000).webRpc, 'Robinhood')
  assert.equal(calls.length, 1)
})

test('startup retries failed scans promptly and backs off during a sustained outage', async () => {
  const { feed, state, reads } = scenario()
  state.scanFailure = true
  const delays = []
  for (let i = 0; i < 9; i++) delays.push(await feed.update())
  assert.deepEqual(delays, [500, 1500, 3000, 6000, 12000, 24000, 48000, 60000, 60000])
  assert.deepEqual(reads.slice(0, 3), [endpoints[0], endpoints[1], endpoints[0]])
  assert.equal(feed.report(60, true, 1000).block, 0)
  state.scanFailure = false
  await feed.update()
  assert.equal(feed.report(60, true, 1000).mode, 'live')
  state.height += 40
  state.scanFailure = true
  assert.equal(await feed.update(), 1500)
  assert.equal(feed.report(60, true, 1040).block, 1000)
})

test('the last verified report survives an outage and recovers via a checked backup', async () => {
  const { feed, state, reads } = scenario()
  await feed.update()
  state.down = true
  await feed.update()
  const stale = feed.report(60, true, 1005)
  assert.equal(stale.mode, 'stale')
  assert.equal(stale.block, 1000)
  state.down = false
  state.height += 30
  await feed.update()
  const fresh = feed.report(60, true, 1030)
  assert.deepEqual(reads, [...endpoints])
  assert.equal(fresh.mode, 'live')
  assert.equal(fresh.webRpc, 'Robinhood')
  assert.equal(fresh.block, 1030)
  assert.equal(fresh.availableSeconds, 126)
})

test('long absences and forks discard disconnected history and expire old drilldowns', async () => {
  const { feed, state } = scenario()
  await feed.update()
  const first = feed.report(60, true, 1000)
  state.height += 3000
  await feed.update()
  const next = feed.report(3600, true, 4001)
  assert.equal(next.availableSeconds, 96)
  assert.throws(() => feed.swaps('0x01', first), /expired/)
  state.height++
  state.fork = true
  await feed.update()
  assert.equal(feed.report(60, true, 4002).mode, 'syncing')
  assert.equal(feed.report(60, true, 4002).block, 0)
  state.fork = false
  await feed.update()
  assert.equal(feed.report(60, true, 4002).mode, 'live')
})

test('reload verifies the cached tip and starts over on a fork or a broken store', async () => {
  const tip = Math.floor(Date.now() / 1000) - 3
  const batches: Batch[] = []
  const storage: HistoryStore = {
    async load() {
      return batches
    },
    async save(batch) {
      batches.push(batch)
    },
  }
  async function resume(store: HistoryStore) {
    const current = scenario(store)
    current.state.height = tip
    await current.feed.update()
    assert.equal(current.feed.report(300, true).block, tip)
    return current
  }
  const first = await resume(storage)
  assert.equal(first.calls.length, 1)
  const second = await resume(storage)
  assert.equal(second.calls.length, 0)
  const r = second.feed.report(300, true)
  assert.equal(r.rows, second.feed.report(300, true).rows)
  assert.equal(r.availableSeconds, 96)
  batches[0]!.page.hash = hex(7)
  const fork = await resume(storage)
  assert.equal(fork.calls.length, 1)
  assert.equal(fork.feed.report(300, true).blockHash, hex(tip))
  const blocked = await resume({
    async load() {
      throw Error('blocked')
    },
    async save() {
      throw Error('blocked')
    },
  })
  assert.equal(blocked.calls.length, 1)
  const full = await resume({
    async load() {
      return []
    },
    async save() {
      throw Error('full')
    },
  })
  assert.equal(full.feed.report(300, true).mode, 'live')
})
