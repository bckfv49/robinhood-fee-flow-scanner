import { mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { gzipSync, gunzipSync } from 'node:zlib'
import { Reader, Reorg } from '../src/chain.ts'
import type { Page } from '../src/model.ts'
import { contiguous, linked, validArchive } from '../web/history.ts'
import { confirmations, endpoints } from '../web/providers.ts'

const started = Date.now()
const deadline = started + 135000
const seconds = 3601
const file = 'dist/history.json.gz'

function details(error: Error) {
  const reason = 'details' in error ? String(error.details) : error.message
  return reason.split('\n')[0]!.slice(0, 130)
}

function oversized(error: Error) {
  return /Reduce page size|too many results|response size|block range|Status: 413/i.test(details(error))
}

// Scheduled builds can reuse the previous public archive. Its newest block
// must match the parent of the fresh range before any swaps are accepted.
async function previous() {
  if (!process.argv.includes('--reuse')) return []
  try {
    const response = await fetch(
      'https://bckfv49.github.io/robinhood-fee-flow-scanner/history.json.gz',
      {
        signal: AbortSignal.timeout(6000),
        redirect: 'error',
      },
    )
    if (!response.ok) return []
    const pages: Page[] = JSON.parse(
      gunzipSync(await response.arrayBuffer(), { maxOutputLength: 64 * 1024 * 1024 }).toString(),
    )
    if (validArchive(pages) && pages.at(-1)!.end > started / 1000 - 3600) return pages
  } catch {
    // A cold build reads the complete range directly.
  }
  return []
}

async function capture() {
  // Pinax retains historical contract state. A node with only the logs cannot
  // reconstruct fee settings and the ETH quote at the end of each page.
  const reader = new Reader(endpoints[0], true, 10000)
  let retries = 0
  async function read<T>(request: () => Promise<T>): Promise<T> {
    try {
      return await request()
    } catch (error) {
      if (!(error instanceof Error) || error instanceof Reorg || oversized(error) || ++retries > 6)
        throw error
      console.warn('Retrying history', error.name, details(error))
      await wait(Math.min(18000, 4000 + 2500 * retries))
      return read(request)
    }
  }
  const [[height], saved] = await Promise.all([
    read(() => Promise.all([reader.height(), reader.connect()])),
    previous(),
  ])
  const tip = height - confirmations
  if (!Number.isSafeInteger(tip) || tip < 1) throw Error('Invalid chain tip')
  const pages: Page[] = []
  let size = 2800
  for (let attempt = 0; attempt < 24; attempt++) {
    const next = pages[0]
    const to = next ? next.from - 1 : tip
    const anchor = saved.at(-1)
    const from = Math.max(1, to - size + 1, anchor && anchor.to < to ? anchor.to + 1 : 1)
    if (to < from || Date.now() >= deadline) break
    let page: Page
    try {
      page = await read(() => reader.scan(from, to, undefined, () => saved))
    } catch (error) {
      if (!(error instanceof Error) || !oversized(error) || size <= 700) throw error
      size = Math.floor(size / 2)
      console.warn('Reducing history page to', size, 'blocks')
      continue
    }
    if (
      page.from !== from ||
      page.to !== to ||
      page.start > page.end ||
      !page.parent ||
      (next && !linked(page, next))
    )
      throw Error('Broken history boundary')
    pages.unshift(page)
    if (anchor && linked(anchor, page)) {
      pages.unshift(...saved.filter((p) => p.end >= pages.at(-1)!.end - 3600))
    }
    const span = pages.at(-1)!.end - pages[0]!.start + 1
    console.log(
      'Blocks',
      from,
      to,
      '·',
      page.swaps.length,
      'swaps ·',
      span,
      's covered ·',
      Date.now() - started,
      'ms',
    )
    if (span < seconds) continue

    const last = pages.at(-1)!
    const [head, block] = await read(() => Promise.all([reader.height(), reader.header(tip)]))
    const now = Math.floor(Date.now() / 1000)
    if (
      !Number.isSafeInteger(head) ||
      head - confirmations < tip ||
      block.hash !== last.hash ||
      block.time !== last.end ||
      last.end < Math.floor(started / 1000) - 60 ||
      last.end > now + 5 ||
      !pages.some((p) => p.swaps.some((s) => s.lp !== null && s.lp > 0))
    )
      throw Error('Invalid, stale or empty history')
    const batches = pages.map((p) => ({ page: p, parent: p.parent }))
    if (contiguous(batches, 0, head - confirmations, now).length !== pages.length)
      throw Error('Invalid history pages')
    return pages
  }
  throw Error('Incomplete history')
}

async function generate() {
  const pages = await capture()
  const raw = JSON.stringify(pages)
  const compressed = gzipSync(raw)
  const tmp = file + '.' + process.pid + '.tmp'
  await mkdir('dist', { recursive: true })
  try {
    await writeFile(tmp, compressed)
    if (Date.now() >= deadline) throw Error('History capture timed out')
    await rename(tmp, file)
  } finally {
    await unlink(tmp).catch(() => {})
  }
  console.log(
    file,
    pages.length,
    'pages through',
    new Date(pages.at(-1)!.end * 1000).toISOString(),
    '·',
    Buffer.byteLength(raw),
    'bytes →',
    compressed.length,
    'gzip ·',
    Date.now() - started,
    'ms',
  )
}

const timeout = setTimeout(
  () => {
    console.error('History capture timed out')
    process.exit(1)
  },
  Math.max(1, deadline - Date.now()),
)
try {
  await generate()
} catch (error) {
  console.error('History unavailable', error instanceof Error ? details(error) : 'RPC error')
  process.exitCode = 1
} finally {
  clearTimeout(timeout)
}
