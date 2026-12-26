import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { encodeAbiParameters, parseAbiParameters, toHex } from 'viem'
import { endpoints, confirmations } from '../web/feed.ts'

const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || undefined })
try {
  const context = await browser.newContext()
  const p = await context.newPage()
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
  const scanAttempts: string[] = []
  let interruptLogs = false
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
  await context.route('**/*', async (route) => {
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
    if (
      interruptLogs &&
      (Array.isArray(body) ? body : [body]).some((item) => item.method === 'eth_getLogs')
    ) {
      scanAttempts.push(host)
      if (scanAttempts.length === 1) return // Wait for the scanner's own timeout.
      if (scanAttempts.length === 2) return route.abort('timedout')
    }
    return route.fulfill({ headers, json: Array.isArray(body) ? body.map(rpc) : rpc(body) })
  })
  await p.clock.install()
  await p.goto(url)
  await p.waitForSelector('#status .live')
  const cover = await p.locator('meta[property="og:image"]').getAttribute('content')
  assert.ok(cover?.endsWith('/scanner.png'))
  assert.deepEqual(await readFile('dist/pages/scanner.png'), await readFile('docs/scanner.png'))
  const block = () => p.locator('#status .block').textContent()
  assert.ok(
    p.workers().some((w) => /\/scanner-[^/]+\.js$/.test(w.url())),
    'Missing background scanner',
  )
  assert.equal(await block(), 'Block 1,000')
  assert.equal(await p.locator('#recording').count(), 0)
  assert.ok(calls.includes('eth_getLogs') && calls.includes('eth_call'))
  await p.locator('#pause').click()
  assert.ok(await p.locator('.mode.paused').isVisible())
  await p.evaluate(() =>
    window.addEventListener(
      'feedchange',
      () => {
        document.body.dataset.received = '1'
      },
      { once: true },
    ),
  )
  tip += 110
  time += 12
  await p.clock.fastForward(12500)
  await p.waitForFunction(() => document.body.dataset.received === '1')
  assert.equal(await block(), 'Block 1,000')
  await p.locator('#pause').click()
  await p.waitForFunction(() => document.querySelector('.block')?.textContent === 'Block 1,110')
  const before = await p.locator('.history-fill').textContent()
  const scans = () => calls.filter((x) => x === 'eth_getLogs').length
  const scanned = scans()
  await p.locator('#query').fill('WETH')
  await p.locator('[data-version="4"]').click()
  await p.locator('[data-metric="1"]').click()
  const requestsBeforeReload = calls.length
  await p.reload()
  await p.waitForSelector('#status .live')
  assert.equal(await block(), 'Block 1,110')
  assert.equal(scans(), scanned)
  assert.ok(calls.slice(requestsBeforeReload).includes('eth_getBlockByNumber'))
  assert.equal(await p.locator('.history-fill').textContent(), before)
  assert.equal(await p.inputValue('#query'), 'WETH')
  assert.equal(await p.locator('[data-version="4"]').getAttribute('aria-pressed'), 'true')
  assert.equal(await p.locator('[data-metric="1"]').getAttribute('aria-pressed'), 'true')
  await p.locator('#reset-view').click()
  assert.equal(await p.inputValue('#query'), '')
  await p.context().setOffline(true)
  await p.waitForSelector('#status .stale')
  assert.equal(await block(), 'Block 1,110')
  tip += 40
  time += 4
  await p.context().setOffline(false)
  await p.waitForFunction(() => document.querySelector('.block')?.textContent === 'Block 1,150')
  // Embedders can block workers. The same scanner must still work without one.
  await p.addInitScript(() => Object.defineProperty(window, 'Worker', { value: undefined }))
  await p.reload()
  await p.waitForSelector('#status .live')
  assert.equal(await block(), 'Block 1,150')
  assert.equal(p.workers().length, 0)
  const requests = calls.length
  await p.goto(url + 'snapshot.html')
  await p.waitForSelector('tbody tr')
  assert.equal(await p.locator('#status .replay').innerText(), 'Snapshot')
  assert.equal(await p.locator('#notice a').getAttribute('href'), './')
  const total = await p.locator('#amount').innerText()
  const matches = await p.locator('#count').innerText()
  await p.goto(url + 'report.html')
  assert.equal(await p.locator('tbody tr').count(), Number(matches))
  assert.equal(await p.locator('.metrics b').first().innerText(), total)
  assert.equal(await p.locator('script').count(), 0)
  assert.match(
    (await p.locator('link[rel="icon"]').getAttribute('href')) ?? '',
    /^data:image\/svg\+xml;base64,/,
  )
  for (const width of [320, 390, 680, 681, 1100]) {
    await p.setViewportSize({ width, height: 844 })
    assert.ok(
      await p.locator('.scroll').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      'Report overflows at ' + width,
    )
    assert.ok(
      await p
        .locator('tbody tr:first-child td:last-child')
        .evaluate((el) => el.getBoundingClientRect().right <= innerWidth),
    )
  }
  assert.equal(calls.length, requests)
  // A node can answer the chain check and then stall on logs. Use a fresh
  // history and interrupt the first scan on both nodes, in turn.
  interruptLogs = true
  const cold = await context.newPage()
  cold.on('pageerror', (error) => failures.push(error.message))
  await cold.goto(url + 'index.html')
  await cold.waitForSelector('#status .live', { timeout: 10000 })
  assert.deepEqual(scanAttempts, [endpoints[0], endpoints[1], endpoints[0]])
  assert.equal(await cold.locator('#status .block').textContent(), 'Block 1,150')
  await cold.close()
  assert.deepEqual(failures, [])
  console.log(
    'Pages build, worker and fallback, mocked RPC polling, pause, verified cache, offline recovery and recording passed',
  )
} finally {
  await browser.close()
}
