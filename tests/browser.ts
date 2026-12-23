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
      await wait(100)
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
    await p.locator('#filters').click()
    await p.locator('input[name=depth]').fill('0')
    await p.locator('input[name=swaps]').fill('0')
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
    await p.mouse.move(0, 0)
    const check = await new AxeBuilder({ page: p })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    for (const v of check.violations)
      errors.push(
        v.id +
          ' ' +
          v.nodes
            .slice(0, 2)
            .map((n) => n.target + ' ' + n.failureSummary)
            .join(' '),
      )
    assert.equal((await fetch(base + '/api/pools?seconds=-1')).status, 400)
    assert.equal((await fetch(base + '/api/swaps?id=foo')).status, 400)
    assert.equal((await fetch(base + '/.env')).status, 404)
    assert.equal((await fetch(base + '/api/pools', { method: 'POST' })).status, 405)
    const standalone = process.env.STANDALONE
    if (standalone) {
      await context.setOffline(true)
      await p.goto(pathToFileURL(standalone).href)
      await p.waitForSelector('tbody tr')
      await p.locator('tbody .pair').first().click()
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
