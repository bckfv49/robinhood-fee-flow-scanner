import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import { Reader } from '../src/chain.ts'
import { manager, usdG, type Page } from '../src/model.ts'

// Compare a direct USDG input from each protocol with the original receipt.
// The first two ABI words are the signed token deltas for both event schemas.
const reader = new Reader(process.env.RPC_URL)
await reader.connect()
const pages: Page[] = JSON.parse(gunzipSync(await readFile('data/mainnet.json.gz')).toString())
for (const v of [3, 4]) {
  const page = pages.find((p) =>
    p.swaps.some((s) =>
      p.pools.some((r) => r.id === s.pool && r.version === v && r.assets[s.input].address === usdG),
    ),
  )!
  const sample = page.swaps.find((s) =>
    page.pools.some((r) => r.id === s.pool && r.version === v && r.assets[s.input].address === usdG),
  )!
  const receipt = await reader.client.getTransactionReceipt({ hash: sample.hash })
  const log = receipt.logs.find((l) => l.logIndex === sample.log)!
  assert.equal(Number(log.blockNumber), sample.block)
  assert.equal(log.address.toLowerCase(), v === 3 ? sample.pool : manager)
  if (v === 4) assert.equal(log.topics[1], sample.pool)
  const offset = 2 + sample.input * 64
  const raw = BigInt.asIntN(256, BigInt('0x' + log.data.slice(offset, offset + 64)))
  const input = Number(v === 4 ? -raw : raw) / 1e6
  assert.ok(input > 0 && Math.abs(sample.volume! - input) < input * 1e-10)
  const fee =
    v === 4 ? parseInt(log.data.slice(-64), 16) : page.pools.find((p) => p.id === sample.pool)!.fee
  const lp = (input * (fee - sample.protocol)) / 1e6
  assert.ok(Math.abs(sample.lp! - lp) < 1e-9)
  const head = await reader.header(sample.block)
  assert.equal(head.time, sample.time)
  assert.equal(head.hash, receipt.blockHash)
  console.log('v' + v, sample.hash, 'log', sample.log, 'USDG in', input, 'estimated LP fee', lp)
}
