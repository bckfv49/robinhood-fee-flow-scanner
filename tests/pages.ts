import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { gzipSync, gunzipSync } from 'node:zlib'
import { chromium } from 'playwright'
import { encodeAbiParameters, parseAbiParameters, toHex } from 'viem'
import { endpoints, confirmations } from '../web/feed.ts'
import { pagesURL, repositoryURL } from '../src/links.ts'
import { unpackPeriods } from '../web/periods.ts'
import { replay, summary } from '../src/ranking.ts'
import { aggregate } from '../web/market.ts'
import { integer, money } from '../web/format.ts'
import { select, defaultView } from '../web/selection.ts'
import { defaultRule, windows, type Page } from '../src/model.ts'

const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || undefined })
try {
  // The worker cache has its own real HTTP test. Always exercise the network
  // paths and IndexedDB recovery here, including when registration is blocked.
  const context = await browser.newContext({ serviceWorkers: 'block' })
  const p = await context.newPage()
  const url = 'https://demo.example/robinhood-fee-flow-scanner/'
  const failures: string[] = []
  p.on('pageerror', (error) => failures.push(error.message))
  p.setDefaultTimeout(7500)
  const mime: Record<string, string> = {
    html: 'text/html',
    gz: 'application/gzip',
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
  let hour: Buffer | undefined
  let interruptLogs = false
  let stalled = false
  let oldArchive: Buffer | undefined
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
      if (name === 'history.json.gz') {
        if (stalled) return
        const archive = oldArchive ?? hour ?? archiveBytes
        oldArchive = undefined
        return archive ? route.fulfill({ contentType: mime.gz, body: archive }) : route.abort()
      }
      if (hour && name === 'index.html')
        return route.fulfill({
          contentType: mime.html,
          body: raw.replace(periodsPattern, '').replace('<html ', '<html data-history '),
        })
      return route.fulfill({
        contentType: mime[name.split('.').at(-1)!],
        body: await readFile('dist/pages/' + name),
      })
    }
    if (hour || stalled) return // Hold both providers while a dated archive is available.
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
    // Only interrupt the three startup attempts at the confirmed head.
    // Older ranges have independent retries and must not count as a cold scan.
    if (
      interruptLogs &&
      (Array.isArray(body) ? body : [body]).some(
        (item) => item.method === 'eth_getLogs' && Number(item.params[0].toBlock) === tip,
      )
    ) {
      scanAttempts.push(host)
      if (scanAttempts.length === 1) return // Wait for the scanner's own timeout.
      if (scanAttempts.length === 2) return route.abort('timedout')
    }
    return route.fulfill({ headers, json: Array.isArray(body) ? body.map(rpc) : rpc(body) })
  })
  // The document alone must be useful, even if scripts and both RPCs stall.
  const raw = await readFile('dist/pages/index.html', 'utf8')
  const periodsPattern = /<script type="application\/json" id="periods">([^<]+)<\/script>/
  const inline = raw.match(periodsPattern)?.[1]
  assert.equal(!!inline, raw.includes(' data-history'))
  const files = await readdir('dist/pages')
  assert.equal(files.includes('history.json.gz'), !!inline)
  for (const pattern of [/^app-.*\.js$/, /^app-.*\.css$/, /^scanner-.*\.js$/])
    assert.equal(files.filter((name) => pattern.test(name)).length, 1)
  for (const file of ['index.html', 'snapshot.html', 'report.html']) {
    const html = file === 'index.html' ? raw : await readFile('dist/pages/' + file, 'utf8')
    assert.ok(html.includes(pagesURL) && html.includes(repositoryURL), file)
    assert.doesNotMatch(html, /{{(pages|repository)URL}}/)
  }
  const archiveBytes = inline ? await readFile('dist/pages/history.json.gz') : undefined
  const opening: Page[] = JSON.parse(
    raw.match(/<script type="application\/json" id="opening">([^<]+)<\/script>/)![1]!,
  )
  const saved: Page[] = archiveBytes ? JSON.parse(gunzipSync(archiveBytes).toString()) : opening
  const report = {
    ...summary(saved, 300, true),
    mode: 'replay' as const,
    hits: [],
    telegram: false,
    rule: defaultRule,
  }
  const active = select(report, defaultView())
  const fees = money(aggregate(active, 0).total)
  const staticPage = await browser.newPage({ javaScriptEnabled: false })
  await staticPage.route('**/*', (route) =>
    route.request().url() === url
      ? route.fulfill({ contentType: 'text/html; charset=utf-8', body: raw })
      : route.abort(),
  )
  await staticPage.goto(url)
  assert.equal(await staticPage.innerText('#amount'), fees)
  assert.equal(await staticPage.innerText('#count'), integer(active.length))
  assert.equal(await staticPage.innerText('#status .mode'), 'Snapshot')
  assert.equal(await staticPage.textContent('#status .block'), 'Block ' + integer(report.block))
  assert.equal(await staticPage.locator('#rows tr').first().getAttribute('data-row'), active[0]!.id)
  for (const width of [320, 390, 768, 1024, 1440]) {
    await staticPage.setViewportSize({ width, height: 900 })
    assert.equal(await staticPage.locator('#chart svg:visible').count(), 1)
    assert.equal(await staticPage.locator('#order').inputValue(), 'bps↓')
    assert.equal(await staticPage.locator('#order option:checked').textContent(), 'Fee yield ↓')
    assert.ok(await staticPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }
  await staticPage.close()
  // Offline links can use the embedded swaps without waiting for a live block.
  const offline = await context.newPage()
  offline.setDefaultTimeout(4000)
  offline.on('pageerror', (error) => failures.push(error.message))
  await offline.addInitScript(() => Object.defineProperty(navigator, 'onLine', { value: false }))
  const recorded = summary(opening, 300, true).rows[0]!
  await offline.goto(url + '#pool=' + recorded.id)
  await offline.waitForSelector('.trade a')
  assert.ok(
    (await offline.innerText('#trade-count')).startsWith(
      integer(recorded.swaps) + ' of ' + integer(recorded.swaps) + ' swaps',
    ),
  )
  await offline.locator('#close').click()
  await offline.goto(url + '#compare=' + recorded.id)
  await offline.waitForSelector('[data-compare-pool="' + recorded.id + '"]')
  await offline.close()
  if (inline) {
    // All four reports must survive the very first visit without a response
    // from either RPC or even the separate file containing the raw swaps.
    const expected = windows.map((seconds) => ({ ...replay(saved, seconds), archived: true }))
    assert.deepEqual(unpackPeriods(JSON.parse(inline)), JSON.parse(JSON.stringify(expected)))
    stalled = true
    const frozen = await context.newPage()
    frozen.on('pageerror', (error) => failures.push(error.message))
    frozen.setDefaultTimeout(4000)
    await frozen.goto(url + '#seconds=3600&metric=1')
    await frozen.waitForSelector('[data-metric="1"][aria-pressed=true]')
    for (const window of expected) {
      await frozen.locator('[data-window="' + window.seconds + '"]').click()
      assert.equal(await frozen.innerText('#status .mode'), 'Snapshot')
      assert.equal(await frozen.innerText('#status .block'), 'Block ' + integer(window.block))
      assert.equal(
        await frozen.innerText('#amount'),
        money(aggregate(select(window, defaultView()), 1).total),
      )
      assert.equal(await frozen.locator('#chart svg:visible').count(), 1)
    }
    await frozen.close()
    stalled = false
  }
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
  await p.addInitScript(() => {
    Object.defineProperty(window, 'Worker', { value: undefined })
    Object.defineProperty(navigator, 'serviceWorker', {
      get() {
        throw new DOMException('Storage blocked', 'SecurityError')
      },
    })
  })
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
  // Simulate an edge still serving the previous deployment's archive.
  if (inline && saved.length > 1) oldArchive = gzipSync(JSON.stringify(saved.slice(0, -1)))
  interruptLogs = true
  const cold = await context.newPage()
  cold.on('pageerror', (error) => failures.push(error.message))
  await cold.addInitScript(() => {
    let updates = 0
    window.addEventListener('feedchange', () => {
      document.body.dataset.scans = String(++updates)
    })
  })
  await cold.goto(url + 'index.html#compare=' + active[0]!.id)
  await cold.waitForSelector('#connection')
  assert.equal(await cold.innerText('#amount'), fees)
  assert.ok(await cold.locator('#pause').isHidden())
  await cold.locator('#rows .pair').first().click()
  const transaction = await cold.locator('.trade a').first().getAttribute('href')
  assert.ok(
    saved.some((page) =>
      page.swaps.some((s) => s.pool === active[0]!.id && transaction?.endsWith(s.hash)),
    ),
  )
  // Live scans must not replace the data behind an open drilldown.
  await cold.waitForFunction(() => Number(document.body.dataset.scans) >= 3, undefined, {
    timeout: 11000,
  })
  assert.equal(await cold.innerText('#status .mode'), 'Snapshot')
  assert.equal(await cold.innerText('#amount'), fees)
  await cold.locator('#close').click()
  await cold.waitForSelector('#status .live', { timeout: 3000 })
  // The visitor opened a different dialog while connecting. Never reopen Compare.
  assert.ok(await cold.locator('dialog').isHidden())
  await cold.locator('[data-window="60"]').click()
  await cold.waitForSelector('[data-window="60"][aria-pressed=true]')
  await cold.waitForSelector('#status .live', { timeout: 10000 })
  assert.equal(await cold.locator('[data-window="60"]').getAttribute('aria-pressed'), 'true')
  assert.ok(await cold.locator('#connection').isHidden())
  assert.deepEqual(scanAttempts, [endpoints[0], endpoints[1], endpoints[0]])
  assert.equal(await cold.locator('#status .block').textContent(), 'Block 1,150')
  await cold.close()
  // A dated hour should work on its own while both RPCs are stalled.
  const end = Math.floor(Date.now() / 1000) - 30
  const pool = active[0]!
  const sample = saved.flatMap((page) => page.swaps).find((s) => s.pool === pool.id)!
  const archive: Page = {
    from: 1,
    to: 4000,
    start: end - 3601,
    end,
    parent: hash(0),
    hash: hash(4000),
    eth: 2000,
    pools: [pool],
    excluded: 0,
    unpriced: 0,
    swaps: [1200, 400, 120, 30, 20, 10].map((ago, i) => ({
      ...sample,
      time: end - ago,
      block: 4000 - ago,
      log: i,
      hash: hash(4000 - ago),
      volume: 100,
      depth: 5000,
      lp: 1,
    })),
  }
  hour = gzipSync(JSON.stringify([archive]))
  if (inline) {
    // A cached page can open in map view and receive a newer archive before
    // the table is first shown. Old HTML rows must not replace the new values.
    const map = await context.newPage()
    map.setDefaultTimeout(5000)
    await map.goto(url + '#layout=map&seconds=300')
    await map.waitForSelector('[data-layout="1"][aria-pressed=true]')
    await map.waitForFunction(() => document.querySelector('.block')?.textContent === 'Block 4,000')
    await map.locator('[data-layout="0"]').click()
    assert.equal(await map.locator('#rows .swaps').first().innerText(), '4')
    await map.close()
  }
  const slow = await context.newPage()
  slow.setDefaultTimeout(7500)
  slow.on('pageerror', (error) => failures.push(error.message))
  await slow.goto(url + '#seconds=3600')
  await slow.waitForFunction(() => document.querySelector('.block')?.textContent === 'Block 4,000')
  await slow.locator('[data-metric="1"]').click()
  for (const [seconds, count] of [
    [60, 3],
    [300, 4],
    [900, 5],
    [3600, 6],
  ] as const) {
    await slow.locator('[data-window="' + seconds + '"]').click()
    assert.equal(await slow.innerText('#amount'), money(count * 100))
    assert.equal(await slow.innerText('#status .mode'), 'Snapshot')
  }
  await slow.evaluate(() => {
    for (const seconds of [60, 900, 300, 3600, 60])
      document.querySelector<HTMLButtonElement>('[data-window="' + seconds + '"]')!.click()
  })
  assert.equal(await slow.innerText('#amount'), money(300))
  await slow.locator('#rows .pair').first().click()
  await slow.waitForSelector('.trade a')
  assert.equal(await slow.locator('.trade a').count(), 3)
  await slow.close()
  assert.deepEqual(failures, [])
  console.log(
    'Static snapshot, drilldown, live handoff, worker and fallback, polling, pause, verified cache, offline recovery and recording passed',
  )
} finally {
  await browser.close()
}
