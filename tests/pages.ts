import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { encodeAbiParameters, parseAbiParameters, toHex } from 'viem'
import { endpoints, confirmations } from '../web/feed.ts'

const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || undefined })
try {
  const p = await browser.newPage()
  const url = 'https://demo.example/robinhood-fee-flow-scanner/'
  const failures: string[] = []
  p.on('pageerror', (error) => failures.push(error.message))
  p.setDefaultTimeout(7500)
  const mime: Record<string, string> = {
    html: 'text/html',
    css: 'text/css',
    js: 'text/javascript',
    svg: 'image/svg+xml',
    woff2: 'font/woff2',
  }
  const hash = (n: number) => toHex(n, { size: 32 })
  let tip = 1000
  let time = Math.floor(Date.now() / 1000)
  const slot = encodeAbiParameters(parseAbiParameters('uint160,int24,uint24,uint24'), [
    2n ** 96n,
    0,
    0,
    0,
  ])
  const calls: string[] = []
  function rpc({ id, method, params }: { id: number; method: string; params: unknown[] }) {
    calls.push(method)
    let result: unknown
    if (method === 'eth_chainId') result = toHex(4663)
    else if (method === 'eth_blockNumber') result = toHex(tip + confirmations)
    else if (method === 'eth_getBlockByNumber') {
      const n = Number(params[0])
      result = {
        number: toHex(n),
        hash: hash(n),
        parentHash: hash(n - 1),
        timestamp: toHex(time - Math.floor((tip - n) / 10)),
        transactions: [],
      }
    } else if (method === 'eth_getLogs') result = []
    else if (method === 'eth_call') {
      const call = params[0] as { data: string }
      result = call.data.startsWith('0x82ad56cb')
        ? encodeAbiParameters(parseAbiParameters('(bool,bytes)[]'), [[[true, slot]]])
        : slot
    } else throw Error('Unexpected request ' + method)
    return { jsonrpc: '2.0', id, result }
  }
  await p.route('**/*', async (route) => {
    const r = route.request()
    const address = r.url()
    if (address.startsWith(url)) {
      const name = address.slice(url.length) || 'index.html'
      assert.match(name, /^[a-zA-Z0-9._-]+$/)
      return route.fulfill({
        contentType: mime[name.split('.').at(-1)!],
        body: await readFile('dist/pages/' + name),
      })
    }
    const host = new URL(address).origin
    if (!endpoints.some((x) => x === host)) {
      failures.push('Unexpected request ' + address)
      return route.abort()
    }
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'content-type',
      'access-control-allow-methods': 'POST, OPTIONS',
    }
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const body = r.postDataJSON()
    return route.fulfill({ headers, json: Array.isArray(body) ? body.map(rpc) : rpc(body) })
  })
  await p.clock.install()
  await p.goto(url)
  await p.waitForSelector('#status .live')
  const block = () => p.locator('#status .block').textContent()
  assert.equal(await block(), 'Block 1,000')
  assert.equal(await p.locator('#recording').count(), 0)
  assert.ok(calls.includes('eth_getLogs') && calls.includes('eth_call'))
  tip += 110
  time += 12
  await p.clock.fastForward(12500)
  await p.waitForFunction(() => document.querySelector('.block')?.textContent === 'Block 1,110')
  await p.context().setOffline(true)
  await p.waitForSelector('#status .stale')
  assert.equal(await block(), 'Block 1,110')
  tip += 40
  time += 4
  await p.context().setOffline(false)
  await p.waitForFunction(() => document.querySelector('.block')?.textContent === 'Block 1,150')
  const requests = calls.length
  await p.goto(url + 'snapshot.html')
  await p.waitForSelector('tbody tr')
  assert.equal(await p.locator('#status .replay').innerText(), 'Snapshot')
  assert.equal(await p.locator('#notice a').getAttribute('href'), './')
  assert.equal(calls.length, requests)
  assert.deepEqual(failures, [])
  console.log('Pages build, mocked RPC polling, offline recovery and recording passed')
} finally {
  await browser.close()
}
