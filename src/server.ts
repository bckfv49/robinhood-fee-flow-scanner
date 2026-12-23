import { createServer, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { gzipSync, gunzipSync } from 'node:zlib'
import { setTimeout as wait } from 'node:timers/promises'
import { Reader, Reorg } from './chain.ts'
import { Alerts, message, telegram } from './alerts.ts'
import { historySeconds, windows, type Page, type Report, type Rule } from './model.ts'
import { evidence, rank, summary } from './ranking.ts'
import { storage } from './storage.ts'

const env = process.env
function number(key: string, defaultValue: number, min = 0, max = 1e9) {
  const value = Number(env[key] || defaultValue)
  if (!Number.isFinite(value) || value < min || value > max) throw Error('Invalid ' + key)
  return value
}
const replay = process.argv.includes('--replay')
const host = env.HOST || '127.0.0.1',
  port = number('PORT', 4663, 1, 65535)
const confirmations = number('CONFIRMATIONS', 32, 1, 1000)
const backfill = number('START_BLOCKS', 420, 1, 500000)
const token = !replay && env.TELEGRAM_BOT_TOKEN,
  chat = !replay && env.TELEGRAM_CHAT_ID
if (!!token !== !!chat) throw Error('Set both Telegram variables or neither')
const rule: Rule = {
  minBps: number('ALERT_BPS', 5),
  minDepth: number('ALERT_DEPTH', 1000),
  minSwaps: number('ALERT_SWAPS', 5, 1),
  window: number('ALERT_SECONDS', 300),
  newOnly: env.ALERT_NEW_ONLY !== 'false',
  maxConcentration: number('ALERT_MAX_TX_PERCENT', 100, 0, 100),
}
if (
  !windows.some((s) => s === rule.window) ||
  ![confirmations, port, backfill, rule.minSwaps].every(Number.isInteger)
)
  throw Error('Check numeric settings and alert window')
const db = await storage(replay ? undefined : env.DATABASE_URL, replay ? undefined : env.REDIS_URL)
let pages: Page[] = replay
  ? JSON.parse(gunzipSync(await readFile('data/mainnet.json.gz')).toString())
  : await db.restore()
let alerts = new Alerts()
let failed = false,
  running = true
const now = () => Math.floor(Date.now() / 1000)
const state = (): Report['mode'] =>
  replay
    ? 'replay'
    : failed
      ? 'stale'
      : !pages.length || now() - pages.at(-1)!.end > 45
        ? 'syncing'
        : 'live'

async function flushAlerts() {
  if (!token || !chat) return
  const queue = alerts.pending
  for (const [id, p] of [...queue].slice(0, 3)) {
    if (alerts.pending.get(id) !== p) continue
    if (await db.claim(id)) {
      if (alerts.pending.get(id) !== p) {
        await db.release(id)
        continue
      }
      try {
        await telegram(message(p.row, rule), token, chat)
      } catch {
        // Move failed sends behind new crossings.
        if (queue.get(id) === p) {
          queue.delete(id)
          queue.set(id, p)
        }
        await db.release(id)
        console.error('Telegram delivery failed. Retrying while the pool qualifies.')
        continue
      }
    }
    if (queue.get(id) === p) queue.delete(id)
  }
}

let delivering = false
function scheduleDelivery() {
  if (delivering || !token || !alerts.pending.size) return
  delivering = true
  void flushAlerts()
    .catch(() => console.error('Delivery queue unavailable'))
    .finally(() => {
      delivering = false
    })
}

async function index() {
  let reader = new Reader(env.RPC_URL)
  let connected = false,
    size = 520
  for (const p of pages) for (const pool of p.pools) reader.known.set(pool.id, pool)
  while (running) {
    let delay = 5000
    try {
      if (!connected) {
        await reader.connect()
        connected = true
      }
      const height = (await reader.height()) - confirmations
      const previous = pages.at(-1)
      if (previous && (await reader.header(previous.to)).hash !== previous.hash) throw new Reorg()
      if (previous && previous.to >= height) {
        await wait(delay)
        continue
      }
      const resume = previous && height - previous.to <= Math.max(backfill, 4000)
      const from = resume ? previous.to + 1 : Math.max(1, height - backfill + 1)
      const to = Math.min(height, from + size - 1)
      const page = await reader.scan(from, to, resume ? previous.hash : undefined)
      await db.save(page)
      if (!resume) {
        pages = []
        alerts = new Alerts()
      }
      pages.push(page)
      while (pages[0]!.end < page.end - historySeconds) pages.shift()
      failed = false
      console.log('Blocks', from, to, '·', page.swaps.length, 'swaps ·', page.excluded, 'excluded')
      if (state() === 'live') {
        const first = pages.find((p) => p.end > page.end - rule.window)!
        alerts.update(rank(pages, rule.window), rule, page.end, first.from)
        scheduleDelivery()
      }
      if (to < height) delay = 100
      size = Math.min(520, size + 40)
    } catch (error) {
      if (error instanceof Reorg) {
        console.warn('Block hash changed. Rebuilding the rolling window.')
        pages = []
        alerts = new Alerts()
        reader = new Reader(env.RPC_URL)
        connected = false
      } else {
        failed = true
        size = Math.max(1, Math.floor(size / 2))
        delay = 10000
        // Provider errors can contain private RPC URLs and credentials.
        console.error(
          'Scan paused.',
          error instanceof Error ? error.name : 'RPC error',
          'Retrying in 10s.',
        )
      }
    }
    await wait(delay)
  }
}

// Reuse aggregation across browsers for the same immutable head.
const summaries = new Map<number, ReturnType<typeof summary>>()
function report(seconds: number): Report {
  let cached = summaries.get(seconds)
  const latest = pages.at(-1)
  if (!cached || cached.blockHash !== (latest?.hash ?? null)) {
    cached = summary(pages, seconds)
    summaries.set(seconds, cached)
  }
  return { ...cached, mode: state(), rule, telegram: !!token, hits: alerts.history }
}
const files = new Map<string, [string, Buffer]>()
for (const [url, mime] of Object.entries({
  '/': 'text/html; charset=utf-8',
  '/app.js': 'text/javascript',
  '/app.css': 'text/css',
  '/mark.svg': 'image/svg+xml',
  '/geist.woff2': 'font/woff2',
})) {
  files.set(url, [mime, await readFile('dist' + (url === '/' ? '/index.html' : url))])
}
function json(res: ServerResponse, data: unknown, status = 200) {
  const payload = Buffer.from(JSON.stringify(data))
  const compressed = payload.length > 2048 && /\bgzip\b/.test(res.req.headers['accept-encoding'] ?? '')
  res.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    vary: 'Accept-Encoding',
    ...(compressed ? { 'content-encoding': 'gzip' } : {}),
  })
  res.end(compressed ? gzipSync(payload, { level: 1 }) : payload)
}
const server = createServer((req, res) => {
  res.setHeader(
    'content-security-policy',
    "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; style-src 'self' 'unsafe-inline'",
  )
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('referrer-policy', 'no-referrer')
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, { error: 'Read only' }, 405)
  let url: URL
  try {
    url = new URL(req.url ?? '/', 'http://localhost')
  } catch {
    return json(res, { error: 'Bad request' }, 400)
  }
  const file = files.get(url.pathname)
  if (file) {
    res.writeHead(200, { 'content-type': file[0] })
    res.end(file[1])
    return
  }
  const q = url.searchParams
  if (url.pathname === '/health') {
    const mode = state()
    return json(
      res,
      { mode, chain: 4663, block: pages.at(-1)?.to ?? null },
      mode === 'live' || replay ? 200 : 503,
    )
  }
  const seconds = Number(q.get('seconds') ?? 300)
  if (!windows.some((w) => w === seconds)) return json(res, { error: 'Unsupported window' }, 400)
  if (url.pathname === '/api/pools') return json(res, report(seconds))
  if (url.pathname === '/api/swaps') {
    const id = q.get('id')?.toLowerCase() ?? ''
    const end = Number(q.get('end') ?? pages.at(-1)?.end)
    if (!/^0x([a-f0-9]{40}|[a-f0-9]{64})$/.test(id) || !Number.isSafeInteger(end))
      return json(res, { error: 'Invalid pool or end time' }, 400)
    const block = Number(q.get('block') ?? pages.at(-1)?.to)
    if (!Number.isSafeInteger(block) || block <= 0 || end <= 0 || end > (pages.at(-1)?.end ?? 0))
      return json(res, { error: 'Invalid block or time' }, 400)
    if (q.has('block') || q.has('hash')) {
      // Multiple blocks in the same second must not change a report already on screen.
      const snapshot = pages.find((p) => p.to === block)
      if (!snapshot || snapshot.end !== end || (q.has('hash') && q.get('hash') !== snapshot.hash))
        return json(res, { error: 'Report expired. Refresh the pool list.' }, 409)
    }
    return json(res, evidence(pages, id, seconds, end, block))
  }
  json(res, { error: 'Not found' }, 404)
})
server.listen(port, host, () => {
  console.log(
    'Fee Flow ·',
    replay ? 'Recorded mainnet swaps' : 'Robinhood Chain · 4663',
    '· http://' + host + ':' + port,
  )
  if (!replay) void index()
})
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, async () => {
    running = false
    server.close()
    await db.close()
    process.exit(0)
  })
