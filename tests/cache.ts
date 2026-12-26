import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname } from 'node:path'
import { chromium } from 'playwright'
import { cacheScript } from '../scripts/cache.ts'

// Service workers need a real, trustworthy origin. Serve the production files
// under the same subpath as Pages and keep public RPCs out of this test.
const folder = '/robinhood-fee-flow-scanner/'
const dir = 'dist/pages'
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
}
let html = await readFile(dir + '/index.html', 'utf8')
let script = await readFile(dir + '/sw.js', 'utf8')
const server = createServer(async (req, res) => {
  const path = new URL(req.url!, 'http://localhost').pathname
  if (path === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>')
  const name = path.slice(folder.length) || 'index.html'
  const type = mime[extname(name)]
  if (!path.startsWith(folder) || !/^[\w.-]+$/.test(name) || !type) return res.writeHead(404).end()
  try {
    const data =
      name === 'sw.js' ? script : name === 'index.html' ? html : await readFile(dir + '/' + name)
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }).end(data)
  } catch {
    res.writeHead(404).end()
  }
})
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || undefined })
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const url = 'http://127.0.0.1:' + address.port + folder
  const context = await browser.newContext()
  context.setDefaultTimeout(10000)
  await context.route('https://**', (route) => route.abort())
  const errors: string[] = []
  context.on('weberror', (error) => errors.push(error.error().message))
  const first = await context.newPage()
  await first.goto(url)
  await first.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated')
  const [original] = await first.evaluate(() => caches.keys())
  assert.ok(original && original.startsWith('fee-flow:' + url + ':'))
  const assets = await first.evaluate(async (key) => {
    const cache = await caches.open(key)
    return (await cache.keys()).map((request) => './' + request.url.slice(location.href.length))
  }, original)
  assert.deepEqual(assets.map((path) => extname(path)).sort(), ['', '.js', '.js', '.svg', '.woff2'])
  assert.ok(assets.includes('./'))
  const sibling = 'fee-flow:' + new URL('/another-project/', url).href + ':v1'
  await first.evaluate(async (key) => {
    await caches.open(key)
  }, sibling)

  // Publish the worker before its matching HTML. A mismatched download must
  // leave the installed scanner intact, including on the next navigation.
  const next = html.replace('<html ', '<html data-release="next" ')
  assert.notEqual(next, html)
  script = await cacheScript(
    dir,
    next,
    assets.filter((path) => path !== './'),
  )
  const update = () =>
    first.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready
      const result = new Promise<string>((resolve) => {
        setTimeout(() => resolve('timeout'), 8000)
        registration.addEventListener(
          'updatefound',
          () => {
            const worker = registration.installing!
            worker.onstatechange = () => {
              if (worker.state === 'installed' || worker.state === 'redundant') resolve(worker.state)
            }
          },
          { once: true },
        )
      })
      await registration.update()
      return result
    })
  assert.equal(await update(), 'redundant')
  await context.setOffline(true)
  const offline = await context.newPage()
  const response = await offline.goto(url + 'index.html?from=link#seconds=60')
  assert.ok(response?.fromServiceWorker())
  await offline.waitForSelector('[data-window="60"][aria-pressed=true]')
  await offline.locator('[data-window="300"]').click()
  await offline.waitForSelector('[data-window="300"][aria-pressed=true]')
  assert.equal(await offline.innerText('#connection'), 'Offline')
  assert.equal(await offline.innerText('#status .mode'), 'Snapshot')
  assert.equal(await offline.locator('#chart svg:visible').count(), 1)
  await offline.fill('#query', 'no-such-pool-987654321')
  await offline.waitForSelector('#empty')
  await offline.fill('#query', '')
  await offline.locator('#rows .pair').first().click()
  assert.match((await offline.locator('.trade a').first().getAttribute('href'))!, /0x[\da-f]{64}$/i)
  await offline.close()

  html = next
  await context.setOffline(false)
  assert.equal(await update(), 'installed')
  assert.ok(await first.evaluate((key) => caches.has(key), original))
  await first.close()
  const upgraded = await context.newPage()
  await upgraded.goto(new URL('/', url).href)
  await upgraded.evaluate(async (scope) => {
    const registration = await navigator.serviceWorker.getRegistration(scope)
    if (!registration) throw Error('Scanner unregistered')
    const worker = registration.waiting ?? registration.active!
    if (worker.state === 'activated') return
    await new Promise<void>((resolve, reject) => {
      setTimeout(() => reject(Error('Cache did not activate')), 10000)
      worker.onstatechange = () => {
        if (worker.state === 'activated') resolve()
      }
    })
  }, url)
  const names = await upgraded.evaluate(() => caches.keys())
  assert.ok(!names.includes(original))
  assert.equal(names.length, 2)
  assert.ok(names.includes(sibling))
  await context.setOffline(true)
  assert.ok((await upgraded.goto(url))?.fromServiceWorker())
  assert.equal(await upgraded.locator('html').getAttribute('data-release'), 'next')
  assert.deepEqual(errors, [])
  console.log('Offline navigation, search, swaps, incomplete rollout and scoped cache upgrade passed')
} finally {
  await browser.close()
  server.close()
  server.closeAllConnections()
}
