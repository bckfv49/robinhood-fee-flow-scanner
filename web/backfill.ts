import type { Page } from '../src/model.ts'
import { Reader, oversized } from '../src/chain.ts'
import { linked, validArchive } from './history.ts'
import { endpoints } from './providers.ts'

// This file is optional and outside the initial render and service worker
// install. Do not mix it with live data until the boundary hashes agree.
export async function downloadHistory() {
  const response = await fetch(new URL('./history.json.gz', import.meta.url), {
    signal: AbortSignal.timeout(12000),
    cache: 'no-cache',
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
  })
  if (!response.ok || !response.body) throw Error('History unavailable')
  const stream = response.body.pipeThrough(new DecompressionStream('gzip'))
  const pages: Page[] = await new Response(stream).json()
  if (!validArchive(pages)) throw Error('Invalid history')
  return pages
}

const maxRange = 4800

type Source = Pick<Reader, 'connect' | 'scan' | 'header'> & Partial<Pick<Reader, 'remember'>>

// The live reader keeps polling independently. Bound the number and size
// of history requests, and reuse verified pool metadata between batches.
export class Backfill {
  private create: (url: string) => Source
  private readers = new Map<string, Source>()
  private size = maxRange
  private saved: Page[] = []
  private pending?: Promise<Page[]>
  private waited = false

  constructor(create?: (url: string) => Source) {
    this.create = create ?? ((url) => new Reader(url, true, 7000))
  }

  preload() {
    return (this.pending ??= downloadHistory().then((pages) => (this.saved = pages)))
  }

  available() {
    return this.saved
  }

  private async range(url: string, slot: number, pages: Page[], from: number, to: number) {
    const key = url + ':' + slot
    let reader = this.readers.get(key)
    if (!reader) {
      reader = this.create(url)
      const anchor = this.saved.at(-1)
      const [, header] = await Promise.all([
        reader.connect(),
        anchor && anchor.to < pages[0]!.from ? reader.header(anchor.to) : undefined,
      ])
      if (anchor && header?.hash === anchor.hash && header.time === anchor.end)
        reader.remember?.(this.saved)
      reader.remember?.(pages)
      this.readers.set(key, reader)
    }
    const first = pages[0]!
    // Reloads from before parent hashes were stored need a boundary check.
    const recheck = !slot && !first.parent
    const [page, start, last] = await Promise.all([
      reader.scan(from, to),
      recheck ? reader.header(first.from) : undefined,
      recheck ? reader.header(first.to) : undefined,
    ])
    if (
      page.from !== from ||
      page.to !== to ||
      !page.parent ||
      (recheck && (last?.hash !== first.hash || start?.parent !== page.hash))
    )
      throw Error('History changed')
    return page
  }

  async previous(pages: Page[], seconds: number, provider: number): Promise<Page[]> {
    const first = pages[0]!
    const latest = pages.at(-1)!
    const missing = seconds - (latest.end - first.start)
    if (missing <= 0 || first.from <= 1) return []

    // Give a nearly complete download a chance to fill the gap, but a stalled
    // CDN must not keep an otherwise usable RPC idle for the full timeout.
    if (!this.waited && this.pending && !this.saved.length) {
      this.waited = true
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          this.pending.catch(() => {}),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 300)
          }),
        ])
      } finally {
        clearTimeout(timer)
      }
    }
    const archive = this.saved
    const anchor = archive.findLast((p) => p.to < first.from && p.end > latest.end - 3600)
    const gap = first.from - 1 - (anchor?.to ?? 0)
    // Estimate request size only. Actual coverage always comes from block times.
    const needed = Math.ceil(missing * 9) + 32
    let remaining = anchor && gap <= this.size * 2 ? gap : Math.min(gap, needed)
    const ranges: { from: number; to: number }[] = []
    let end = first.from - 1
    while (remaining && ranges.length < 2) {
      const count = Math.min(remaining, this.size)
      ranges.push({ from: end - count + 1, to: end })
      end -= count
      remaining -= count
    }

    // Only the archive provider retains older contract state. For recent
    // ranges try the other node immediately if the first one stalls.
    const results = await Promise.allSettled(
      ranges.map(async ({ from, to }, i) => {
        const recent = latest.end - first.start + (i * this.size) / 8 < 480
        const primary = recent ? provider : 0
        try {
          return await this.range(endpoints[primary]!, i, pages, from, to)
        } catch (error) {
          if (!recent || oversized(error)) throw error
          return this.range(endpoints[primary ? 0 : 1], i, pages, from, to)
        }
      }),
    )
    const older: Page[] = []
    for (const result of results) {
      if (result.status === 'rejected') break
      const page = result.value
      const newer = older[0] ?? first
      if (page.end > newer.start || (newer.parent && !linked(page, newer))) break
      older.unshift(page)
    }
    if (older.length < ranges.length) {
      this.readers.clear()
      const failed = results[0]
      const retrySmaller = this.size > 600 && failed?.status === 'rejected' && oversized(failed.reason)
      this.size = Math.max(320, Math.floor(this.size / 2))
      // Only a range limit benefits from immediate retries. Keep normal
      // backoff for outages and rate limits.
      if (retrySmaller) return this.previous(pages, seconds, provider)
    } else {
      this.size = Math.min(maxRange, this.size * 2)
    }
    if (anchor && end === anchor.to && older.length === ranges.length) {
      if (linked(anchor, older[0] ?? first))
        older.unshift(...archive.slice(0, archive.indexOf(anchor) + 1))
      this.saved = []
    }
    return older
  }
}
