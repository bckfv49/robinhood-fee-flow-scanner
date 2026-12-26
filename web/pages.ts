import { defaultRule, type Page, type Report } from '../src/model.ts'
import { evidence, summary } from '../src/ranking.ts'
import { scan, scope } from './bridge.ts'
import { unpackPeriods } from './periods.ts'
import { interval, maxGap } from './providers.ts'

let reports = new Map<number, Report>()
const embedded = document.getElementById('periods')?.textContent
const recorded = new Map(
  (embedded ? unpackPeriods(JSON.parse(embedded)) : []).map((r) => [r.seconds, r]),
)
let preload = document.documentElement.hasAttribute('data-history')
// This small, dated recording is only for the first screen. It is never
// appended to the worker's verified history or written to IndexedDB.
const opening: Page[] = JSON.parse(document.getElementById('opening')!.textContent!)
const previews = new Map<number, Report>()
const extent = opening.at(-1)!.end - opening[0]!.start + 1
let retrying = false
function preview(seconds: number): Report {
  const span = Math.min(seconds, extent)
  let report = previews.get(span)
  if (!report) {
    report = {
      ...summary(opening, seconds, true),
      mode: 'replay',
      telegram: false,
      hits: [],
      rule: { ...defaultRule },
    }
    previews.set(span, report)
  }
  return {
    ...report,
    seconds,
    opening: !navigator.onLine ? 'offline' : retrying ? 'retrying' : 'connecting',
  }
}
let reading = false
let reconnecting = !navigator.onLine
let timer: number
const notify = () => window.dispatchEvent(new Event('feedchange'))

async function read() {
  window.clearTimeout(timer)
  if (document.hidden || reading || !navigator.onLine) return
  reading = true
  try {
    const update = async () => {
      if (document.hidden || !navigator.onLine) return interval
      if (preload) {
        preload = false
        void scan({
          kind: 'preload',
          anchor: recorded.get(3600)?.block,
          hash: recorded.get(3600)?.blockHash,
        })
          .then((rows) => {
            const head = rows[0]
            if (!head) return
            const previous = recorded.get(head.seconds)
            if (previous && (head.end < previous.end || head.block < previous.block)) return
            for (const report of rows) recorded.set(report.seconds, report)
            notify()
          })
          .catch(() => {})
      }
      const { delay, reports: next } = await scan({ kind: 'update' })
      reports = new Map(next.map((r) => [r.seconds, r]))
      retrying = !next.length
      blocked = false
      return delay
    }
    let delay: number
    try {
      delay = navigator.locks
        ? await navigator.locks.request(scope, { signal: AbortSignal.timeout(8000) }, update)
        : await update()
    } catch {
      // A blocked Web Locks API must not block reading public data.
      delay = await update()
    }
    reconnecting = !navigator.onLine
    notify()
    if (!document.hidden && navigator.onLine) timer = window.setTimeout(read, delay)
  } catch {
    retrying = true
    reconnecting = true
    notify()
    if (!document.hidden && navigator.onLine) timer = window.setTimeout(read, interval)
  } finally {
    reading = false
  }
}
function wake() {
  if (!navigator.onLine) reconnecting = true
  notify()
  void read()
}
document.addEventListener('visibilitychange', wake)
window.addEventListener('online', wake)
window.addEventListener('offline', wake)
window.addEventListener('pageshow', (e) => {
  if (e.persisted) wake()
})
// Installation runs alongside the live scan. The first screen and live feed
// also work in browsers that disallow persistent storage.
async function enableCache() {
  try {
    await navigator.serviceWorker?.register('./sw.js', { scope: './', updateViaCache: 'none' })
  } catch {
    // Sandboxed frames can reject access to the serviceWorker property itself.
  }
}
void enableCache()

let filling = false
let blocked = false
void read()

async function extend(seconds: number) {
  if (filling || blocked || document.hidden || !navigator.onLine) return
  filling = true
  let next: Report[] = []
  try {
    next = await scan({ kind: 'history', seconds })
  } catch {
    // The next successful live update can retry without hiding existing prices.
  } finally {
    filling = false
  }
  if (!next.length) {
    blocked = true
    return
  }
  reports = new Map(next.map((r) => [r.seconds, r]))
  notify()
}

export async function pools(seconds: number, current?: Report) {
  const value = reports.get(seconds)
  const online = navigator.onLine && !reconnecting
  const anchor = recorded.get(3600)?.block
  const target =
    anchor && value && anchor < value.block && value.block - anchor <= maxGap
      ? 3600
      : Math.max(300, seconds)
  if (online && !current && value?.mode === 'live' && value.availableSeconds <= target)
    void extend(target)

  // Keep the entire selected period visible while fetching the gap up to
  // the live block. Show the archive's own timestamp and never call it Live.
  const snapshot = recorded.get(seconds)
  if (
    snapshot &&
    (current?.archived ||
      (!current &&
        navigator.onLine &&
        (!value ||
          (value.availableSeconds <= seconds &&
            snapshot.block <= value.block &&
            snapshot.end > Date.now() / 1000 - 3600)) &&
        snapshot.end <= Date.now() / 1000 + 5))
  ) {
    return {
      ...snapshot,
      opening: !online ? 'offline' : retrying || value?.mode === 'stale' ? 'retrying' : 'connecting',
    }
  }
  if (!value || current?.opening) return preview(seconds)
  if (!online) return { ...value, mode: 'stale' as const }
  if (value.mode === 'live' && Math.abs(Date.now() / 1000 - value.end) > 45)
    return { ...value, mode: 'syncing' as const }
  return value
}

export async function swaps(id: string, d: Report) {
  const { seconds, block, blockHash, end, from, archived } = d
  if (d.opening && !archived) return evidence(opening, id, seconds, end, block)
  return scan({ kind: 'swaps', pool: id, at: { seconds, block, blockHash, end, from, archived } })
}
