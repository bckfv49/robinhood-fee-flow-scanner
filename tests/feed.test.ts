import assert from 'node:assert/strict'
import test from 'node:test'
import { type Hex, type Page } from '../src/model.ts'
import { Reorg } from '../src/chain.ts'
import { BrowserFeed, confirmations, endpoints } from '../web/feed.ts'

const hex = (n: number) => ('0x' + n.toString(16).padStart(64, '0')) as Hex
function scenario() {
  const state = { height: 1000, down: false, fork: false }
  const reads: string[] = []
  const calls: [number, number, string | undefined][] = []
  const feed = new BrowserFeed((url) => ({
    async connect() {
      reads.push(url)
      if (state.down) throw Error('offline')
    },
    async header(n) {
      return { time: n, hash: hex(n), parent: hex(n - 1) }
    },
    async height() {
      if (state.down) throw Error('offline')
      return state.height + confirmations
    },
    async scan(from, to, parent) {
      calls.push([from, to, parent])
      if (state.fork) throw new Reorg()
      const page: Page = {
        from,
        to,
        hash: hex(to),
        start: from,
        end: to,
        eth: 2500,
        swaps: [],
        pools: [],
        excluded: 0,
        unpriced: 0,
      }
      return page
    },
  }))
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
