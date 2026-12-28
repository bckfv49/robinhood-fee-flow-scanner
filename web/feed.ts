import { Backfill } from './backfill.ts'
import { Reader, Reorg } from '../src/chain.ts'
import { defaultRule, historySeconds, type Report, type Page } from '../src/model.ts'
import { contiguous, linked, recentHour, type Batch, type HistoryStore } from './history.ts'
import { summary, evidence } from '../src/ranking.ts'

import { confirmations, interval, endpoints, maxGap } from './providers.ts'
export { confirmations, interval, endpoints } from './providers.ts'
const providers = ['Pinax', 'Robinhood']
type Chain = Pick<Reader, 'connect' | 'height' | 'header' | 'scan'> & Partial<Pick<Reader, 'remember'>>

async function withTimeout<T>(request: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error('Storage timed out')), 2000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
// One contiguous history per tab. Never stitch data across an outage or a fork.
export class BrowserFeed {
  private pages: Page[] = []
  private reader: Chain
  private ready = false
  private failures = 0
  private size = 96
  private makeReader: (endpoint: string) => Chain
  private provider = 0
  private lastSource = 0
  private inFlight: Promise<number> | undefined

  private history: Backfill
  private extending?: Promise<boolean>
  private storage?: HistoryStore
  private reports = new Map<number, ReturnType<typeof summary>>()

  constructor(makeReader?: (endpoint: string) => Chain, storage?: HistoryStore) {
    this.storage = storage
    this.history = new Backfill(makeReader)
    // Fail over promptly at startup. On a slow network allow longer requests
    // after both nodes have been tried or when resuming an existing history.
    this.makeReader =
      makeReader ??
      ((url) => new Reader(url, true, this.pages.length || this.failures >= 2 ? 8500 : 4000))
    this.reader = this.makeReader(endpoints[0])
  }

  get hasBlock() {
    return this.pages.length > 0
  }

  update() {
    if (!this.inFlight)
      this.inFlight = this.read().finally(() => {
        this.inFlight = undefined
      })
    return this.inFlight
  }

  private initial?: Promise<Batch[]>

  private anchor?: number
  async preload(anchor?: number) {
    this.anchor = anchor
    // Share the initial database read with the live poll. A returning visitor
    // with an hour already on disk doesn't need another archive download.
    const cached = await (this.initial ??= this.load())
    const last = cached.at(-1)?.page
    if (last && recentHour(cached[0]!.page, last)) return []
    return this.history.preload()
  }

  extend(seconds: number) {
    if (!this.extending)
      this.extending = this.prepend(seconds).finally(() => {
        this.extending = undefined
      })
    return this.extending
  }

  private async prepend(seconds: number) {
    const first = this.pages[0]
    if (!first || this.failures) return false
    const older = await this.history.previous(this.pages, seconds, this.provider)
    // A concurrent live scan can append data or replace the entire chain.
    if (!older.length || first !== this.pages[0]) return false
    const boundary = older.at(-1)!
    this.pages.unshift(...older)
    this.trim()
    // Storage is a convenience. Never hold a completed chart behind disk I/O.
    if (this.storage) {
      const storage = this.storage
      const batches = older.map((page) => ({ page, parent: page.parent }))
      if (!first.parent) batches.push({ page: first, parent: boundary.hash })
      void Promise.all(batches.map((batch) => storage.save(batch))).catch(() => {
        this.storage = undefined
      })
    }
    return true
  }

  private async load(): Promise<Batch[]> {
    if (!this.storage) return []
    try {
      return await withTimeout(this.storage.load(this.pages.at(-1)?.to ?? 0))
    } catch {
      this.storage = undefined
      return []
    }
  }

  private async restore(tip: number, reader: Chain, cached: Batch[]) {
    if (!cached.length) return false
    const previous = this.pages.at(-1),
      after = previous?.to ?? 0
    let restored: Page[]
    try {
      restored = contiguous(cached, after, tip, Math.floor(Date.now() / 1000))
      if (previous && restored.length) {
        const first = restored[0]!
        if (
          first.from !== after + 1 ||
          first.start < previous.end ||
          cached.find((b) => b.page.to === first.to)?.parent !== previous.hash
        )
          return false
      }
    } catch {
      // A blocked or full browser store should never stop the live session.
      this.storage = undefined
      return false
    }
    const last = restored.at(-1)
    if (!last) return false
    // Recheck the stored tip on the active provider before showing any cached rows.
    const head = await reader.header(last.to)
    if (head.hash !== last.hash || head.time !== last.end) return false
    reader.remember?.(restored)
    this.pages.push(...restored)
    this.trim()
    this.failures = 0
    this.lastSource = this.provider
    return tip === last.to || (tip - last.to < 96 && Date.now() - last.end * 1000 < 15000)
  }

  private trim() {
    const latest = this.pages.at(-1)!
    while (this.pages[0]!.end < latest.end - historySeconds) this.pages.shift()
    this.reports.clear()
  }

  private async tip() {
    const check = async (reader: Chain, provider: number, connected = false) => {
      const [head] = await Promise.all([reader.height(), connected ? undefined : reader.connect()])
      if (!Number.isSafeInteger(head) || head <= confirmations) throw Error('Missing chain tip')
      return { reader, provider, head }
    }
    const primary = check(this.reader, this.provider, this.ready)
    if (this.ready || this.pages.length || this.failures) return primary

    // Give the archive node a short lead on cold starts with a large range.
    // The fallback can answer the height quickly but stall on a large log query.
    let timer: ReturnType<typeof setTimeout> | undefined
    const delay = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.anchor ? 500 : 250)
      primary.catch(() => resolve())
    })
    const other = (this.provider + 1) % endpoints.length
    try {
      return await Promise.any([
        primary,
        delay.then(() => check(this.makeReader(endpoints[other]!), other)),
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  private async read() {
    const started = Date.now()
    try {
      const stored = this.initial ?? this.load()
      this.initial = undefined
      const [{ reader, provider, head }, cached] = await Promise.all([this.tip(), stored])
      this.provider = provider
      this.reader = reader
      this.ready = true
      const height = head - confirmations
      if (await this.restore(height, reader, cached)) {
        // Count time already spent since the shared scan, allowing for the confirmation lag.
        const age = Math.max(0, Date.now() - this.pages.at(-1)!.end * 1000 - 3500)
        return Math.max(1500, interval - age)
      }
      const previous = this.pages.at(-1)
      if (previous && height <= previous.to) {
        if (height === previous.to) {
          if ((await reader.header(height)).hash !== previous.hash) throw new Reorg()
          this.failures = 0
        }
        return interval
      }
      const resume =
        previous &&
        (height - previous.to <= 1800 ||
          (height - previous.to <= maxGap && recentHour(this.pages[0]!, previous)))
      // The embedded block is a range hint, never proof of continuity. Request
      // the whole gap on the first attempt and keep it for one provider
      // failover. If both fail, retry with a small range.
      const anchor = this.anchor && (this.history.available().at(-1)?.to ?? this.anchor)
      const cold =
        !previous &&
        anchor !== undefined &&
        Number.isSafeInteger(anchor) &&
        anchor > 0 &&
        anchor < height
      const bridge = cold && this.failures < 2 && height - anchor <= maxGap
      // When the snapshot is too old for one scan, start with a single
      // history page. Its timestamps usually cover the five-minute view.
      const recent = cold && !bridge && !this.failures ? 2800 : Math.min(this.size, 96)
      const from = resume ? previous.to + 1 : bridge ? anchor + 1 : Math.max(1, height - recent + 1)
      // A verified resume has a bounded range. Avoid waiting for a
      // new polling cycle after every small batch unless the node failed.
      const to = resume && this.failures ? Math.min(height, from + this.size - 1) : height
      const next = await reader.scan(
        from,
        to,
        resume ? previous.hash : undefined,
        bridge ? () => this.history.available() : undefined,
      )
      this.anchor = undefined
      if (resume && next.start < previous.end) throw new Reorg()
      if (!resume) this.pages = []
      this.pages.push(next)
      this.trim()
      this.failures = 0
      // When the archive won the race, publish a single complete update.
      const saved = this.history.available().at(-1)
      if (bridge && saved && linked(saved, next)) await this.prepend(3600)
      if (this.storage) {
        try {
          await withTimeout(
            this.storage.save({ page: next, parent: resume ? previous.hash : next.parent }),
          )
        } catch {
          this.storage = undefined
        }
      }
      this.lastSource = this.provider
      this.size = Math.min(360, this.size + 48)
      return to < height ? 3000 : Math.max(1500, interval - (Date.now() - started))
    } catch (error) {
      this.ready = false
      if (error instanceof Reorg) {
        this.anchor = undefined
        this.pages = []
        this.reports.clear()
        this.reader = this.makeReader(endpoints[this.provider]!)
        this.size = 96
        this.failures = 0
        return 1000
      }
      this.failures++
      this.provider = (this.provider + 1) % endpoints.length
      this.reader = this.makeReader(endpoints[this.provider]!)
      this.size = Math.max(16, Math.floor(this.size / 2))
      if (!this.pages.length)
        return this.failures === 1 ? 500 : Math.min(60000, 1500 * 2 ** Math.min(6, this.failures - 2))
      return this.failures === 1 ? 1500 : Math.min(60000, interval * 2 ** Math.min(3, this.failures - 2))
    }
  }

  report(seconds: number, online: boolean, now = Math.floor(Date.now() / 1000)): Report {
    const head = this.pages.at(-1)
    const outdated = head && (now - head.end > 45 || head.end - now > 45)
    // With less history than the selected span, all longer windows have
    // identical rows, bucket boundaries and comparison availability.
    const span = head ? Math.min(seconds, head.end - this.pages[0]!.start + 1) : 0
    let data = this.reports.get(span)
    if (!data) {
      data = summary(this.pages, seconds, true)
      this.reports.set(span, data)
    }
    return {
      ...data,
      seconds,
      mode: !online || this.failures ? 'stale' : !head || outdated ? 'syncing' : 'live',
      webRpc: providers[head ? this.lastSource : this.provider]!,
      telegram: false,
      hits: [],
      rule: { ...defaultRule },
    }
  }
  swaps(id: string, d: Pick<Report, 'seconds' | 'block' | 'end' | 'blockHash' | 'from'>) {
    if (!this.pages.some((p) => p.to === d.block && p.end === d.end && p.hash === d.blockHash))
      throw Error('expired')
    // Older pages may have arrived after the user opened a pool.
    return evidence(
      this.pages.filter((p) => p.from >= d.from),
      id,
      d.seconds,
      d.end,
      d.block,
    )
  }
}
