import { defaultRule, type Page, type Report } from '../src/model.ts'
import { evidence, summary } from '../src/ranking.ts'
import { scan, scope } from './bridge.ts'
import { interval } from './providers.ts'

const reports = new Map<number, Promise<Report>>()
// This small, dated recording is only for the first screen. It is never
// appended to the worker's verified history or written to IndexedDB.
const opening: Page[] = JSON.parse(document.getElementById('opening')!.textContent!)
const previews = new Map<number, Report>()
let received = false
let retrying = false
function preview(seconds: number): Report {
  let report = previews.get(seconds)
  if (!report) {
    report = {
      ...summary(opening, seconds, true),
      mode: 'replay',
      telegram: false,
      hits: [],
      rule: { ...defaultRule },
    }
    previews.set(seconds, report)
  }
  return { ...report, opening: !navigator.onLine ? 'offline' : retrying ? 'retrying' : 'connecting' }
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
      const { delay, hasBlock } = await scan({ kind: 'update' })
      received ||= hasBlock
      retrying = !hasBlock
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
    reports.clear()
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
void read()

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

export async function pools(seconds: number, current?: Report) {
  if (!received || current?.opening) return preview(seconds)
  const online = navigator.onLine && !reconnecting
  // Coalesce interactions for the same window. A late reply cannot repopulate
  // a cache cleared by a newer scan.
  let pending = reports.get(seconds)
  if (!pending) {
    pending = scan({ kind: 'report', seconds, online: true })
    reports.set(seconds, pending)
    pending.catch(() => {
      if (reports.get(seconds) === pending) reports.delete(seconds)
    })
  }
  const value = await pending
  if (!online) return { ...value, mode: 'stale' as const }
  if (value.mode === 'live' && Math.abs(Date.now() / 1000 - value.end) > 45)
    return { ...value, mode: 'syncing' as const }
  return value
}

export async function swaps(id: string, d: Report) {
  const { seconds, block, blockHash, end } = d
  if (d.opening) return evidence(opening, id, seconds, end, block)
  return scan({ kind: 'swaps', pool: id, at: { seconds, block, blockHash, end } })
}
