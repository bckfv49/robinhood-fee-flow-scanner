import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { encodeAbiParameters, parseAbiParameters, toHex, type Hex } from 'viem'
import { fetchBatch, Reader, Reorg } from '../src/chain.ts'
import { factory, manager, native, reference, usdG, weth } from '../src/model.ts'

// Two v3 tiers, one unrelated v3 lookalike and a swap in the v4 reference pool.
function fixture(mixedCase = false) {
  const reader = new Reader(undefined, true)
  const hash = (n: number) => toHex(n, { size: 32 })
  const rpcHex = (value: Hex) => (mixedCase ? '0x' + value.slice(2).toUpperCase() : value)
  const ids = [100, 500, 3000].map((n) => toHex(n, { size: 20 }))
  const symbols: Hex[] = [],
    cuts: Hex[] = []
  let quotes = 0
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const sqrt = 2n ** 96n
  reader.header = async (n) => ({ hash: hash(n), parent: hash(n - 1), time: n })
  Object.assign(reader.client, {
    async request({ method, params }: { method: string; params: [{ topics: [Hex[]] }] }) {
      assert.equal(method, 'eth_getLogs')
      const [v3, v4] = params[0].topics[0].map(rpcHex)
      return [...ids, manager].map((address, i) => ({
        address,
        blockNumber: toHex(2),
        blockHash: hash(2),
        transactionHash: rpcHex(hash(i + 10)),
        logIndex: toHex(i),
        topics: address === manager ? [v4, rpcHex(reference), hash(0)] : [v3, hash(0), hash(0)],
        data:
          address === manager
            ? encodeAbiParameters(parseAbiParameters('int128,int128,uint160,uint128,int24,uint24'), [
                -1000000n,
                999500n,
                sqrt,
                100000000n,
                0,
                500,
              ])
            : encodeAbiParameters(parseAbiParameters('int256,int256,uint160,uint128,int24'), [
                1000000n,
                -999500n,
                sqrt,
                100000000n,
                0,
              ]),
      }))
    },
    async readContract({
      address,
      functionName,
      args,
      blockNumber,
    }: {
      address: Hex
      functionName: string
      args: unknown[]
      blockNumber: bigint
    }) {
      assert.equal(blockNumber, 2n)
      switch (functionName) {
        case 'poolKeys':
          return [native, usdG, 500, 10, native]
        case 'getSlot0':
          quotes++
          return [sqrt, 0, 100, 500]
        case 'token0':
          return weth
        case 'token1':
          return usdG
        case 'fee':
          return Number(address)
        case 'getPool':
          assert.equal(address, factory)
          return args[2] === 3000 ? native : toHex(Number(args[2]), { size: 20 })
        case 'slot0':
          cuts.push(address)
          return [sqrt, 0, 0, 0, 0, 4, true]
        case 'symbol':
          symbols.push(address)
          await gate
          return address === weth ? 'WETH' : 'USDG'
        default:
          throw Error(functionName)
      }
    },
  })
  return { reader, ids, symbols, cuts, quotes: () => quotes, release, hash }
}

test('verified pools read cuts alongside symbols and share token and quote calls within a block', async () => {
  const { reader, ids, symbols, cuts, quotes, release } = fixture()
  const scan = reader.scan(1, 2)
  await setImmediate()
  const concurrentCuts = cuts.slice()
  release()
  const first = await scan
  assert.deepEqual(concurrentCuts, ids.slice(0, 2))
  assert.deepEqual(symbols.sort(), [weth, usdG].sort())
  assert.equal(quotes(), 1)
  assert.deepEqual(
    first.pools.map((p) => p.id),
    [...ids.slice(0, 2), reference],
  )
  assert.equal(first.excluded, 1)
  assert.deepEqual(
    first.swaps.map((s) => s.protocol),
    [25, 125, 100],
  )
  const warm = await reader.scan(1, 2)
  assert.deepEqual(warm, first)
  assert.equal(symbols.length, 2)
  assert.equal(quotes(), 2)
  assert.equal(cuts.length, 4)
})

test('the last header is checked after symbol and fee reads complete', async () => {
  const { reader, release, hash } = fixture()
  const scan = reader.scan(1, 2)
  await setImmediate()
  reader.header = async () => ({ hash: hash(3), parent: hash(1), time: 2 })
  release()
  await assert.rejects(scan, Reorg)
})

test('mixed-case event selectors, pool IDs and transaction hashes decode identically', async () => {
  const normal = fixture()
  const mixed = fixture(true)
  normal.release()
  mixed.release()
  assert.deepEqual(await mixed.reader.scan(1, 2), await normal.reader.scan(1, 2))
})

test('a reverting v3 lookalike is probed only once', async () => {
  const reader = new Reader()
  const id = toHex(123, { size: 20 })
  let calls = 0
  Object.assign(reader.client, {
    async readContract() {
      calls++
      const cause = Object.assign(Error(), { name: 'ContractFunctionRevertedError' })
      throw Error('Read failed', { cause })
    },
  })
  for (const block of [1n, 2n])
    assert.deepEqual(await reader.resolve([id], new Map(), new Map(), block), [])
  assert.ok(reader.forks.has(id))
  assert.equal(calls, 3)
})

test('a simultaneous revert cannot mask a transport failure or poison the fork cache', async () => {
  const reader = new Reader()
  const id = toHex(123, { size: 20 })
  const offline = Error('Gateway timeout')
  Object.assign(reader.client, {
    async readContract({ functionName }: { functionName: string }) {
      if (functionName === 'token0') throw Object.assign(Error(), { name: 'AbiDecodingZeroDataError' })
      throw offline
    },
  })
  await assert.rejects(reader.resolve([id], new Map(), new Map(), 1n), offline)
  assert.ok(!reader.forks.has(id))
})

test('single-call batches reject malformed JSON and non-object replies', async (t) => {
  const body = JSON.stringify([{ id: 1, method: 'eth_chainId' }])
  let reply = ''
  t.mock.method(globalThis, 'fetch', async () => new Response(reply))
  for (reply of ['null', 'true', '1', '"ok"', '{'])
    await assert.rejects(fetchBatch('https://example.test', { body }), /Unexpected RPC response/)
  await assert.rejects(fetchBatch('https://example.test', { body: '[' }), /Invalid RPC request/)
})

test('the Pinax single-call workaround also applies with a trailing slash', async (t) => {
  const bodies: boolean[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    bodies.push(Array.isArray(body))
    const answer = ({ id }: { id: number }) => ({ id, jsonrpc: '2.0', result: '0x1237' })
    return Response.json(Array.isArray(body) ? body.map(answer) : answer(body))
  })
  for (const url of [
    'https://robinhood.rpc.pinax.network',
    'https://robinhood.rpc.pinax.network/',
    'https://robinhood.rpc.pinax.network.example.test/',
  ])
    await new Reader(url, true).connect()
  assert.deepEqual(bodies, [false, false, true])
})

test('an internal provider error wrapped as a revert by viem stays retryable', async (t) => {
  const reader = new Reader('https://rpc.example.test', true)
  const id = toHex(123, { size: 20 })
  let failing = true
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const requests = JSON.parse(String(init.body))
    const reply = ({ id }: { id: number }) => ({
      jsonrpc: '2.0',
      id,
      error: failing
        ? { code: -32603, message: 'Upstream unavailable' }
        : { code: 3, message: 'execution reverted' },
    })
    return Response.json(Array.isArray(requests) ? requests.map(reply) : reply(requests))
  })
  await assert.rejects(reader.resolve([id], new Map(), new Map(), 1n), /Upstream unavailable/)
  assert.ok(!reader.forks.has(id))
  failing = false
  assert.deepEqual(await reader.resolve([id], new Map(), new Map(), 2n), [])
  assert.ok(reader.forks.has(id))
})
