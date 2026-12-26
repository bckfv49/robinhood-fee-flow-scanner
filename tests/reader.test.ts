import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { encodeAbiParameters, parseAbiParameters, toHex, type Hex } from 'viem'
import { Reader, Reorg } from '../src/chain.ts'
import { factory, manager, native, reference, usdG, weth } from '../src/model.ts'

// Two v3 tiers, one unrelated v3 lookalike and a swap in the v4 reference pool.
function fixture() {
  const reader = new Reader(undefined, true)
  const hash = (n: number) => toHex(n, { size: 32 })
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
      const [v3, v4] = params[0].topics[0]
      return [...ids, manager].map((address, i) => ({
        address,
        blockNumber: toHex(2),
        blockHash: hash(2),
        transactionHash: hash(i + 1),
        logIndex: toHex(i),
        topics: address === manager ? [v4, reference, hash(0)] : [v3, hash(0), hash(0)],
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
