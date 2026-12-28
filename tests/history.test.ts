import assert from 'node:assert/strict'
import test from 'node:test'
import { gzipSync } from 'node:zlib'
import { fetchBatch, Reorg } from '../src/chain.ts'
import type { Hex, Page, Pool, Swap } from '../src/model.ts'
import { windows, native, usdG } from '../src/model.ts'
import { BrowserFeed, confirmations, endpoints } from '../web/feed.ts'
import { contiguous, validArchive, type Batch } from '../web/history.ts'

const hex = (n: number) => ('0x' + n.toString(16).padStart(64, '0')) as Hex
const pool: Pool = {
  id: hex(7),
  version: 4,
  fee: 500,
  assets: [
    { address: native, symbol: 'ETH' },
    { address: usdG, symbol: 'USDG' },
  ],
}
const tip = Math.floor(Date.now() / 1000) - 3
function page(from: number, to: number): Page {
  const swaps: Swap[] = []
  for (let block = from; block <= to; block++) {
    swaps.push({
      pool: pool.id,
      block,
      hash: hex(block),
      time: block,
      log: 0,
      input: 0,
      depth: 2000,
      lp: 0.5,
      bps: 1,
      fee: 500,
      protocol: 0,
      volume: 1000,
    })
  }
  return {
    from,
    to,
    parent: hex(from - 1),
    hash: hex(to),
    start: from,
    end: to,
    pools: [pool],
    swaps,
    eth: 2000,
    excluded: 0,
    unpriced: 0,
  }
}

function setup() {
  const cache = new Map<number, Batch>()
  const scans: [number, number][] = []
  const state = {
    tip,
    fork: false,
    wrongParent: false,
    failFirst: false,
    limit: Infinity,
    hold: Promise.resolve(),
    offline: false,
  }
  const create = () =>
    new BrowserFeed(
      (url) => ({
        async connect() {
          if (state.offline && url === endpoints[1]) throw Error('Offline')
        },
        async height() {
          return state.tip + confirmations
        },
        async header(n) {
          return { time: n, hash: hex(n), parent: hex(n - 1) }
        },
        async scan(from, to) {
          scans.push([from, to])
          if (to - from + 1 > state.limit) throw Error('Reduce page size')
          if (state.failFirst && url === endpoints[0]) throw Error('RPC unavailable')
          if (to < tip) await state.hold
          else if (state.fork) throw new Reorg()
          const batch = page(from, to)
          if (state.wrongParent && to < tip) batch.hash = hex(0)
          return batch
        },
      }),
      {
        async load(after) {
          return [...cache.values()]
            .filter((b) => b.page.to > after)
            .sort((a, b) => a.page.to - b.page.to)
        },
        async save(batch) {
          cache.set(batch.page.to, batch)
        },
      },
    )
  return { feed: create(), create, scans, state }
}

test('backfill keeps live updates independent, freezes open details and persists all four windows', async () => {
  const { feed, state, scans, create } = setup()
  await feed.update()
  const before = feed.report(3600, true)
  assert.equal(before.rows, feed.report(300, true).rows)
  let release!: () => void
  state.hold = new Promise((resolve) => {
    release = resolve
  })
  const pending = feed.extend(3600)
  assert.equal(pending, feed.extend(3600))
  state.tip += 10
  await feed.update()
  assert.equal(feed.report(3600, true).block, state.tip)
  release()
  assert.equal(await pending, true)
  assert.equal(feed.swaps(pool.id, before).length, 96)
  const count = scans.length
  const restored = create()
  await restored.update()
  for (const seconds of windows) {
    const data = feed.report(seconds, true)
    assert.equal(data.end - data.start + 1, seconds)
    assert.equal(data.rows[0]!.swaps, seconds)
    assert.equal(data.rows[0]!.volume, seconds * 1000)
    assert.equal(feed.swaps(pool.id, data).length, seconds)
    assert.deepEqual(restored.report(seconds, true).rows, data.rows)
  }
  assert.equal(scans.length, count)
})

test('mismatched and late ranges never extend a new fork', async () => {
  const { feed, state } = setup()
  await feed.update()
  state.wrongParent = true
  assert.equal(await feed.extend(3600), false)
  assert.equal(feed.report(3600, true).availableSeconds, 96)
  state.wrongParent = false
  let release!: () => void
  state.hold = new Promise((resolve) => {
    release = resolve
  })
  const pending = feed.extend(3600)
  state.fork = true
  state.tip++
  await feed.update()
  release()
  assert.equal(await pending, false)
  assert.equal(feed.hasBlock, false)
})

test('a verified archive needs only the missing blocks, never a repeated download', async (t) => {
  const { feed, scans, create } = setup()
  const older = page(tip - 3900, tip - 181)
  const newer = page(tip - 180, tip - 120)
  assert.equal(validArchive([older, { ...newer, parent: hex(0) }]), false)
  assert.equal(validArchive([older, { ...newer, from: newer.from + 1 }]), false)
  assert.equal(contiguous([{ page: older }, { page: newer }], 0, tip, tip).length, 2)
  const request = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(gzipSync(JSON.stringify([older, newer]))),
  )
  await Promise.all([feed.preload(), feed.update()])
  assert.equal(await feed.extend(3600), true)
  assert.deepEqual(scans, [
    [tip - 95, tip],
    [tip - 119, tip - 96],
  ])
  assert.equal(feed.report(3600, true).rows[0]!.swaps, 3600)
  const restored = create()
  await Promise.all([restored.preload(), restored.update()])
  assert.equal(request.mock.callCount(), 1)
  assert.equal(restored.report(3600, true).rows[0]!.swaps, 3600)
})

test('a cold visit scans the gap once while the complete archive is in flight', async (t) => {
  const { feed, scans, create } = setup()
  const anchor = tip - 120
  const archive = page(tip - 3900, anchor)
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const request = t.mock.method(globalThis, 'fetch', async () => {
    await gate
    return new Response(gzipSync(JSON.stringify([archive])))
  })
  const preload = feed.preload(anchor)
  await feed.update()
  assert.equal(feed.report(60, true).rows[0]!.swaps, 60)
  const pending = feed.extend(3600)
  release()
  await preload
  assert.ok(await pending)
  for (const seconds of windows) {
    const report = feed.report(seconds, true)
    assert.equal(report.rows[0]!.swaps, seconds)
    assert.equal(report.end, tip)
    assert.equal(feed.swaps(pool.id, report).length, seconds)
  }
  const restored = create()
  await Promise.all([restored.preload(anchor), restored.update()])
  assert.equal(restored.report(3600, true).rows[0]!.swaps, 3600)
  assert.deepEqual(scans, [[anchor + 1, tip]])
  assert.equal(request.mock.callCount(), 1)
})

test('an explicit provider range limit retries smaller contiguous pages without a poll delay', async () => {
  const { feed, scans, state } = setup()
  state.limit = 2500
  await feed.update()
  assert.equal(await feed.extend(3600), true)
  assert.equal(feed.report(3600, true).rows[0]!.swaps, 3600)
  assert.deepEqual(
    scans.slice(1).map(([from, to]) => to - from + 1),
    [4800, 4800, 2400, 2400],
  )
})

test('an unresponsive archive cannot stall RPC history or alter a completed window', async (t) => {
  const { feed, scans } = setup()
  const anchor = tip - 120
  const archive = page(tip - 3900, anchor)
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  t.mock.method(globalThis, 'fetch', async () => {
    await gate
    return new Response(gzipSync(JSON.stringify([archive])))
  })
  const preload = feed.preload(anchor)
  await feed.update()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const loading = feed.extend(3600)
  assert.equal(scans.length, 1)
  t.mock.timers.tick(300)
  assert.equal(await loading, true)
  const report = feed.report(3600, true)
  assert.equal(report.rows[0]!.swaps, 3600)
  assert.equal(scans[1]![1], anchor)
  release()
  await preload
  assert.deepEqual(feed.report(3600, true), report)
})

test('an already available hour is joined before the first live reports leave the worker', async (t) => {
  const { feed, scans } = setup()
  const anchor = tip - 1300
  const archive = page(tip - 5000, anchor)
  t.mock.method(globalThis, 'fetch', async () => new Response(gzipSync(JSON.stringify([archive]))))
  await feed.preload(anchor)
  await feed.update()
  assert.deepEqual(scans, [[anchor + 1, tip]])
  assert.equal(feed.report(3600, true).rows[0]!.swaps, 3600)
  assert.equal(await feed.extend(3600), false)
})

test('a backup provider can complete the entire cold gap after a failed scan', async (t) => {
  const { feed, scans, state } = setup()
  state.failFirst = true
  const anchor = tip - 600
  const archive = page(tip - 5000, anchor)
  t.mock.method(globalThis, 'fetch', async () => new Response(gzipSync(JSON.stringify([archive]))))
  await feed.preload(anchor)
  assert.equal(await feed.update(), 500)
  assert.equal(feed.hasBlock, false)
  await feed.update()
  assert.equal(feed.report(3600, true).webRpc, 'Robinhood')
  assert.equal(feed.report(3600, true).rows[0]!.swaps, 3600)
  assert.deepEqual(scans, [
    [anchor + 1, tip],
    [anchor + 1, tip],
  ])
})

test('an embedded block number never joins a mismatched chain', async (t) => {
  const { feed, scans } = setup()
  const anchor = tip - 400
  const archive = { ...page(tip - 4000, anchor), hash: hex(0) }
  t.mock.method(globalThis, 'fetch', async () => new Response(gzipSync(JSON.stringify([archive]))))
  await Promise.all([feed.preload(anchor), feed.update()])
  assert.equal(await feed.extend(3600), false)
  assert.equal(feed.report(3600, true).availableSeconds, 400)
  assert.deepEqual(scans, [[anchor + 1, tip]])
})

test('a one-item RPC response is matched by ID and multi-call batches stay intact', async (t) => {
  let reply: unknown = { id: 1, result: 'ok' }
  const requests: unknown[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)))
    return Response.json(reply)
  })
  const one = { id: 1, method: 'eth_chainId' }
  const many = [one, { id: 2, method: 'eth_blockNumber' }]
  const send = (calls: unknown[]) => fetchBatch(endpoints[0], { body: JSON.stringify(calls) })
  assert.deepEqual(await (await send([one])).json(), [reply])
  reply = { id: 2, result: 'wrong' }
  await assert.rejects(send([one]), /Unexpected RPC response/)
  reply = [
    { id: 1, result: 'ok' },
    { id: 2, result: 'ok' },
  ]
  assert.deepEqual(await (await send(many)).json(), reply)
  assert.deepEqual(requests, [one, one, many])
})
