import { Reader, Reorg } from '../src/chain.ts'
import { defaultRule, historySeconds, type Report, type Page } from '../src/model.ts'
import { contiguous, type HistoryStore } from './history.ts'
import { summary, evidence } from '../src/ranking.ts'

export const confirmations = 32
export const interval = 12000
export const endpoints = [
  'https://robinhood.rpc.pinax.network',
  'https://rpc.mainnet.chain.robinhood.com',
] as const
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

  private storage?: HistoryStore
  private reports = new Map<number, ReturnType<typeof summary>>()

  constructor(
    makeReader: (endpoint: string) => Chain = (url) => new Reader(url, true),
    storage?: HistoryStore,
  ) {
    this.storage = storage
    this.makeReader = makeReader
    this.reader = makeReader(endpoints[0])
  }

  update() {
    if (!this.inFlight)
      this.inFlight = this.read().finally(() => {
        this.inFlight = undefined
      })
    return this.inFlight
  }

  private async restore(tip: number, reader: Chain) {
    if (!this.storage) return false
    const previous = this.pages.at(-1),
      after = previous?.to ?? 0
    let restored: Page[]
    try {
      const cached = await withTimeout(this.storage.load(after))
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

  private async read() {
    const started = Date.now()
    const reader = this.reader
    try {
      const [head] = await Promise.all([reader.height(), this.ready ? undefined : reader.connect()])
      if (!Number.isSafeInteger(head) || head <= confirmations) throw Error('Missing chain tip')
      this.ready = true
      const height = head - confirmations
      if (await this.restore(height, reader)) {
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
      const resume = previous && height - previous.to <= 1800
      const from = resume ? previous.to + 1 : Math.max(1, height - Math.min(this.size, 96) + 1)
      const to = Math.min(height, from + this.size - 1)
      const next = await reader.scan(from, to, resume ? previous.hash : undefined)
      if (resume && next.start < previous.end) throw new Reorg()
      if (!resume) this.pages = []
      this.pages.push(next)
      this.trim()
      if (this.storage) {
        try {
          await withTimeout(
            this.storage.save({ page: next, parent: resume ? previous.hash : undefined }),
          )
        } catch {
          this.storage = undefined
        }
      }
      this.failures = 0
      this.lastSource = this.provider
      this.size = Math.min(360, this.size + 48)
      return to < height ? 3000 : Math.max(1500, interval - (Date.now() - started))
    } catch (error) {
      this.ready = false
      if (error instanceof Reorg) {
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
      return Math.min(60000, interval * 2 ** Math.min(3, this.failures - 1))
    }
  }

  report(seconds: number, online: boolean, now = Math.floor(Date.now() / 1000)): Report {
    const head = this.pages.at(-1)
    const outdated = head && (now - head.end > 45 || head.end - now > 45)
    let data = this.reports.get(seconds)
    if (!data) {
      data = summary(this.pages, seconds, true)
      this.reports.set(seconds, data)
    }
    return {
      ...data,
      mode: !online || this.failures ? 'stale' : !head || outdated ? 'syncing' : 'live',
      webRpc: providers[head ? this.lastSource : this.provider]!,
      telegram: false,
      hits: [],
      rule: { ...defaultRule },
    }
  }
  swaps(id: string, d: Report) {
    if (!this.pages.some((p) => p.to === d.block && p.end === d.end && p.hash === d.blockHash))
      throw Error('expired')
    return evidence(this.pages, id, d.seconds, d.end, d.block)
  }
}
