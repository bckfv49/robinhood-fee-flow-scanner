import type { Report, Swap } from '../src/model.ts'
import { defaultView, select } from '../web/selection.ts'
import { clock, integer, money, percent } from '../web/format.ts'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium } from 'playwright'
import { pathToFileURL } from 'node:url'
import { AxeBuilder } from '@axe-core/playwright'

const port = 17663
const server = spawn(process.execPath, ['src/server.ts', '--replay'], {
  env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'inherit'],
})
const base = 'http://127.0.0.1:' + port
const errors: string[] = []
try {
  await Promise.race([
    once(server.stdout, 'data'),
    once(server, 'exit').then(() => {
      throw Error('Replay failed')
    }),
  ])
  const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || undefined })
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 } })
    const p = await context.newPage()
    p.setDefaultTimeout(6000)
    p.on('pageerror', (e) => errors.push(e.message))
    p.on('console', (e) => {
      if (e.type() === 'error') errors.push(e.text())
    })
    await p.goto(base)
    await p.waitForSelector('tbody tr')
    await p.evaluate(() => document.fonts.ready)
    const snapshot = process.env.SCREENSHOTS
    for (const width of [1440, 1024, 768, 600, 390, 360, 320]) {
      await p.setViewportSize({ width, height: width > 900 ? 960 : 844 })
      await wait(120)
      if (snapshot && (width === 1440 || width === 390)) {
        await p.screenshot({ path: snapshot + '/' + width + '.png' })
      }
      const overflow = await p.evaluate(() => [
        document.documentElement.scrollWidth - innerWidth,
        document.querySelector('table')!.scrollWidth - document.querySelector('.table-box')!.clientWidth,
      ])
      if (overflow.some((n) => n > 1)) errors.push(width + 'px overflow ' + overflow.join(','))
    }
    await p.setViewportSize({ width: 390, height: 844 })
    assert.ok((await p.locator('tbody tr').first().boundingBox())!.y < 780)
    await p.locator('#filters').click()
    await p.locator('input[name=minDepth]').fill('0')
    await p.locator('input[name=minSwaps]').fill('0')
    await p.locator('button[type=submit]').click()
    await p.locator('[data-version="4"]').click()
    assert.equal(await p.locator('tbody .badge').first().textContent(), 'v4')
    await p.locator('tbody .pair').first().click()
    await p.waitForSelector('.trade a')
    assert.match(
      (await p.locator('.trade a').first().getAttribute('href')) ?? '',
      /^https:\/\/robinhoodchain.blockscout.com\/tx\/0x[0-9a-f]{64}$/,
    )
    await p.keyboard.press('Escape')
    await p.locator('[data-pin]').first().click()
    await p.reload()
    await p.waitForSelector('tbody tr')
    assert.equal(await p.locator('[data-version="4"]').getAttribute('aria-pressed'), 'true')
    await p.locator('#pins').click()
    assert.equal(await p.locator('tbody tr').count(), 1)
    await p.locator('#scanner').click()
    await p.setViewportSize({ width: 1280, height: 900 })
    await p.locator('[data-window="900"]').click()
    await p.waitForSelector('[data-window="900"][aria-pressed=true]')
    await p.locator('[data-metric="1"]').click()
    await p.locator('#chart').focus()
    await p.keyboard.press('ArrowLeft')
    await p.keyboard.press('Enter')
    assert.equal(await p.locator('#dialog-title').innerText(), 'Interval activity')
    await p.locator('#close').click()
    await p.locator('[data-sort=volume]').click()
    const download = p.waitForEvent('download')
    await p.locator('#export').click()
    const csv = await (await download).createReadStream()
    let content = ''
    for await (const part of csv) content += part.toString()
    assert.match(content, /fee_yield_bp/)
    assert.equal(content.split('\r\n').length, 1 + Number(await p.locator('#count').innerText()))
    await p.locator('#query').fill('no-match-xyz')
    assert.ok(await p.locator('#empty').isVisible())
    await p.locator('#clear').click()
    await p.locator('#alerts').click()
    assert.match(await p.locator('#settings').innerText(), /ALERT_SECONDS/)
    await p.keyboard.press('Escape')
    await p.locator('#guide').click()
    assert.ok(await p.locator('dialog').isVisible())
    await p.keyboard.press('Escape')
    // Capture link and config writes without changing the user's system clipboard.
    await p.evaluate(() =>
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (value: string) => {
            document.body.dataset.copied = value
          },
        },
      }),
    )
    const copied = async () => p.evaluate(() => document.body.dataset.copied!)
    const fits = async (label: string) => {
      const extra = await p.locator('#body').evaluate((el) => el.scrollWidth - el.clientWidth)
      if (extra > 1) errors.push(label + ' overflows dialog by ' + extra)
    }
    const audit = async (label: string) => {
      await p.mouse.move(0, 0)
      await wait(240)
      const check = await new AxeBuilder({ page: p })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze()
      for (const v of check.violations)
        errors.push(
          label +
            ' ' +
            v.id +
            ' ' +
            v.nodes
              .slice(0, 2)
              .map((n) => n.target + ' ' + n.failureSummary)
              .join(' '),
        )
    }
    const poolReport = (await (await fetch(base + '/api/pools?seconds=300')).json()) as Report
    const active = select(poolReport, defaultView())
    const pool = active[0]!
    const endpoint = base + '/api/pools?seconds=300'
    const plain = await fetch(endpoint, { headers: { 'accept-encoding': 'gzip;q=0' } })
    const zipped = await fetch(endpoint, { headers: { 'accept-encoding': 'gzip' } })
    assert.equal(plain.headers.get('content-encoding'), null)
    assert.equal(zipped.headers.get('content-encoding'), 'gzip')
    assert.deepEqual(await zipped.json(), await plain.json())
    const params = new URLSearchParams({
      seconds: '300',
      id: pool.id,
      end: String(poolReport.end),
      block: String(poolReport.block),
      hash: poolReport.blockHash!,
    })
    const response = await fetch(base + '/api/swaps?' + params)
    assert.equal(response.status, 200)
    assert.equal(((await response.json()) as Swap[]).length, pool.swaps)
    params.set('hash', '0x' + '0'.repeat(64))
    assert.equal((await fetch(base + '/api/swaps?' + params)).status, 409)

    await p.locator('[data-window="300"]').click()
    await p.waitForSelector('[data-window="300"][aria-pressed=true]')
    await p.locator('#screens').selectOption('preset:Active pools')
    if (!(await p.locator('#head .bps[aria-sort=descending]').count()))
      await p.locator('[data-sort=bps]').click()
    await p.locator('[data-metric="0"]').click()
    assert.equal(await p.locator('#count').innerText(), String(active.length))
    assert.ok(await p.locator('.movement').first().isVisible())
    // Check object identity, independent of how fast the CI runner happens to be.
    const reuse = await p.evaluate(() => {
      const get = (s: string) => document.querySelector<HTMLElement>(s)!
      const row = get('#rows tr'),
        chart = get('#chart svg'),
        star = get('[data-pin]')
      star.focus()
      star.click()
      const saved = star.getAttribute('aria-pressed') === 'true'
      const pin =
        star === document.activeElement && row === get('#rows tr') && chart === get('#chart svg')
      get('[data-pin]').click()
      const toggled = (get('[data-pin]').getAttribute('aria-pressed') === 'true') !== saved
      get('[data-metric="1"]').click()
      const metric = row === get('#rows tr')
      get('[data-metric="0"]').click()
      const plot = get('#chart svg')
      get('[data-page="1"]').click()
      const page = plot === get('#chart svg')
      get('[data-page="-1"]').click()
      get('[data-sort=bps]').click()
      const sort = plot === get('#chart svg')
      get('[data-sort=bps]').click()
      return { pin, toggled, metric, page, sort }
    })
    assert.deepEqual(reuse, { pin: true, toggled: true, metric: true, page: true, sort: true })
    for (const seconds of [900, 300]) {
      const report = (await (await fetch(base + '/api/pools?seconds=' + seconds)).json()) as Report
      await p.locator('[data-window="' + seconds + '"]').click()
      await p.waitForSelector('[data-window="' + seconds + '"][aria-pressed=true]')
      const cells = await p.locator('#rows tr').evaluateAll((rows) =>
        rows.map((row) => [
          row.getAttribute('data-row'),
          ...['volume', 'swaps', 'lp', 'tier'].map(
            (key) =>
              row
                .querySelector('.' + key)
                ?.textContent?.trim()
                .split(' ')[0],
          ),
        ]),
      )
      assert.deepEqual(
        cells,
        select(report, defaultView())
          .slice(0, 15)
          .map((r) => [r.id, money(r.volume), integer(r.swaps), money(r.lp), percent(r.lastFee)]),
      )
    }
    await p.locator('#peak').click()
    await p.locator('.result').first().click()
    await p.waitForSelector('.trade a')
    await p.locator('#return').click()
    assert.equal(await p.locator('#dialog-title').innerText(), 'Interval activity')
    await p.locator('#close').click()
    await p.locator('tbody .pair').first().click()
    await p.waitForSelector('.trade a')
    const tradeCount = await p.locator('.trade').count()
    assert.ok((await p.locator('.trade').first().boundingBox())!.y < 690)
    await p.locator('#top-only').click()
    const targets = await p
      .locator('.trade a')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('href')))
    assert.ok(targets.length > 0 && targets.every((href) => href?.endsWith(pool.largestTx!)))
    await p.locator('#top-only').click()
    assert.equal(await p.locator('.trade').count(), tradeCount)
    await p.locator('#close').click()
    await p.locator('#report').click()
    const preview = p.frameLocator('#report-preview')
    await preview.locator('tbody tr').first().waitFor()
    assert.equal(await preview.locator('tbody tr').count(), active.length)
    assert.equal(
      await preview.locator('.metrics b').first().innerText(),
      await p.locator('#amount').innerText(),
    )
    assert.equal(await preview.locator('script').count(), 0)
    assert.ok(
      await preview.locator('.brand img').evaluate((el) => (el as HTMLImageElement).naturalWidth > 0),
    )
    const saved = p.waitForEvent('download')
    await p.locator('#save-report').click()
    let html = ''
    for await (const part of await (await saved).createReadStream()) html += part.toString()
    assert.ok(html.includes(poolReport.blockHash!))
    assert.ok(html.includes('data:image/svg+xml;base64,'))
    assert.equal(html, await p.locator('#report-preview').getAttribute('srcdoc'))
    await fits('Report')
    await p.locator('#close').click()
    await p.locator('#compare').click()
    assert.equal(await p.locator('[data-drop]').count(), 2)
    assert.equal(await p.locator('.compare-plot [class^=stroke]').count(), 2)
    await p.locator('#find-pool').fill(active[2]!.id)
    await p.keyboard.press('Enter')
    assert.equal(await p.locator('[data-drop]').count(), 3)
    await p.locator('[data-axis="2"]').click()
    if (snapshot) await p.screenshot({ path: snapshot + '/compare.png' })
    await p.locator('#compare-link').click()
    const comparison = new URL(await copied())
    const hash = new URLSearchParams(comparison.hash.slice(1))
    assert.deepEqual(
      hash.getAll('compare'),
      active.slice(0, 3).map((r) => r.id),
    )
    assert.equal(hash.get('axis'), '2')
    const shared = await context.newPage()
    try {
      await shared.goto(comparison.href)
      await shared.locator('[data-axis="2"][aria-pressed="true"]').waitFor()
      assert.equal(await shared.locator('[data-drop]').count(), 3)
    } finally {
      await shared.close()
    }
    await audit('Compare')
    await p.setViewportSize({ width: 320, height: 760 })
    await fits('Compare')
    await p.locator('[data-drop]').last().click()
    await p.locator('[data-compare-pool]').first().click()
    await p.waitForSelector('.trade a')
    await fits('Pool details')
    await p.locator('#return').click()
    assert.equal(await p.locator('[data-axis="2"]').getAttribute('aria-pressed'), 'true')
    await p.keyboard.press('Escape')

    await p.locator('#query').fill(
      pool.assets
        .map((a) => a.symbol)
        .reverse()
        .join(' / '),
    )
    assert.ok(await p.locator('[data-id="' + pool.id + '"]').isVisible())
    await p.locator('#pins').click()
    await p.locator('#scanner').click()
    assert.equal(
      await p.locator('#query').inputValue(),
      pool.assets
        .map((a) => a.symbol)
        .reverse()
        .join(' / '),
    )
    await p.locator('#filters').click()
    await fits('Pool filters')
    await p.locator('[name=minTransactions]').fill('2')
    await p.locator('[name=title]').fill('Test / <one>')
    await p.locator('#save-screen').click()
    assert.equal(await p.locator('#screens').inputValue(), 'saved:Test / <one>')
    await p.locator('#share').click()
    const screen = new URL(await copied())
    assert.equal(new URLSearchParams(screen.hash.slice(1)).get('minTransactions'), '2')
    assert.ok(!screen.href.includes('Test'))
    await p.reload()
    await p.locator('#screens').selectOption('saved:Test / <one>')
    assert.ok(await p.locator('[data-id="' + pool.id + '"]').isVisible())
    await p.locator('#filters').click()
    await p.locator('[data-remove]').click()
    await p.locator('#remove').click()
    assert.equal(await p.locator('#screens option[value^="saved:"]').count(), 0)
    await p.locator('#query').fill('')
    await p.locator('#screens').selectOption('preset:Broad activity')
    const expected = poolReport.rows.filter(
      (r) =>
        r.depth !== null &&
        r.depth >= 1000 &&
        r.transactions >= 8 &&
        r.concentration !== null &&
        r.concentration <= 40,
    )
    assert.equal(await p.locator('#count').innerText(), String(expected.length))
    await p.locator('#screens').selectOption('preset:All pools')
    const unquoted = poolReport.rows.find((r) => r.lp === null)
    if (unquoted) {
      await p.locator('#query').fill(unquoted.id)
      assert.equal(await p.locator('#amount').innerText(), '—')
      assert.ok(await p.locator('#coverage').isVisible())
      await p.locator('#query').fill('')
    }
    await p.locator('#screens').selectOption('preset:Active pools')
    await p.locator('[data-layout="1"]').click()
    assert.ok((await p.locator('.tile').count()) <= 12)
    await p.setViewportSize({ width: 1440, height: 960 })
    await p.waitForFunction(() => document.querySelectorAll('.tile').length > 12)
    await audit('Fee map')
    if (snapshot) await p.locator('.table-box').screenshot({ path: snapshot + '/map.png' })
    await p.locator('.tile').first().click()
    await p.waitForSelector('.trade a')
    await p.locator('#trade-sort').selectOption('yield')
    await p.locator('#side').selectOption({ index: 1 })
    await p.locator('#minimum').fill('99999999999')
    assert.ok(await p.locator('#export-swaps').isDisabled())
    await p.locator('#side').selectOption({ index: 0 })
    await p.locator('#minimum').fill('0')
    const swapsDownload = p.waitForEvent('download')
    await p.locator('#export-swaps').click()
    let swapsCsv = ''
    for await (const part of await (await swapsDownload).createReadStream()) swapsCsv += part.toString()
    assert.match(swapsCsv, /input_address/)
    const lines = swapsCsv.split('\r\n').slice(1)
    assert.ok(lines.length > 0)
    const scores = lines.map((row) => Number(row.split('","').at(-1)!.replace('"', '')))
    for (let i = 1; i < scores.length; i++) assert.ok(scores[i - 1]! >= scores[i]!)
    await audit('Swaps')
    await p.locator('#close').click()
    await p.locator('[data-layout="0"]').click()
    await p.locator('#alerts').click()
    await p.locator('#alert-form [name=top]').fill('40')
    await p.locator('#alert-form [name=window]').selectOption('60')
    await p.waitForSelector('#preview strong')
    assert.match(await p.locator('#settings').innerText(), /ALERT_MAX_TX_PERCENT=40/)
    assert.match(await p.locator('#settings').innerText(), /ALERT_SECONDS=60/)
    await audit('Alert preview')
    await p.locator('#close').click()
    await audit('Scanner')
    assert.equal((await fetch(base + '/api/pools?seconds=-1')).status, 400)
    assert.equal((await fetch(base + '/api/swaps?id=foo')).status, 400)
    assert.equal((await fetch(base + '/.env')).status, 404)
    assert.equal((await fetch(base + '/api/pools', { method: 'POST' })).status, 405)
    // A reduced first batch after failover may cover only seven seconds.
    const short = await context.newPage()
    const row = active[0]!
    const first = {
      ...poolReport,
      mode: 'live',
      start: poolReport.end - 6,
      availableSeconds: 7,
      bucketSeconds: 1,
      rows: [{ ...row, series: [[59, row.lp, row.volume, row.swaps, row.bps]] }],
    }
    await short.clock.install()
    await short.clock.pauseAt(new Date(Date.now() + 60_000))
    let current = first
    await short.route('**/api/pools?*', (route) => route.fulfill({ json: current }))
    await short.goto(base)
    await short.waitForSelector('#chart svg')
    const labels = (await short.locator('#chart text').allTextContents()).filter((s) => s.includes(':'))
    assert.equal(labels[0], clock(first.start))
    assert.equal(labels.at(-1), clock(first.end))
    assert.deepEqual(labels, [...new Set(labels)])
    // Self-hosted live reports have no webRpc. Closing a dialog should catch
    // up immediately even if the periodic refresh was skipped while it was open.
    const block = short.locator('#status .block')
    await short.locator('#guide').click()
    current = { ...first, block: first.block + 1 }
    await short.clock.fastForward(8000)
    assert.equal(await block.textContent(), 'Block ' + integer(first.block))
    await short.locator('#close').click()
    await short.getByText('Block ' + integer(current.block), { exact: true }).waitFor({ timeout: 3000 })
    await short.close()
    const standalone = process.env.STANDALONE
    if (standalone) {
      await context.setOffline(true)
      await p.goto(pathToFileURL(standalone).href)
      await p.waitForSelector('tbody tr')
      await p.locator('#compare').click()
      await p.waitForSelector('.compare-plot')
      await p.locator('[data-compare-pool]').first().click()
      await p.waitForSelector('.trade a')
      await p.keyboard.press('Escape')
      await p.locator('[data-window="900"]').click()
      await p.waitForSelector('[data-window="900"][aria-pressed=true]')
      assert.match(await p.locator('#status').innerText(), /Snapshot/)
    }
    assert.deepEqual(errors, [])
    console.log('Browser interactions, viewport checks, CSV, API boundaries and axe checks passed')
  } finally {
    await browser.close()
  }
} finally {
  server.kill()
}
