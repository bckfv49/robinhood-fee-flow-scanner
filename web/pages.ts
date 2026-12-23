import type { Report } from '../src/model.ts'
import { interval, BrowserFeed } from './feed.ts'
import { browserHistory } from './history.ts'

const scope = 'fee-flow:4663:v1:' + location.pathname
const feed = new BrowserFeed(undefined, browserHistory(scope))
let reading = false
let reconnecting = !navigator.onLine
let timer: number
const notify = () => window.dispatchEvent(new Event('feedchange'))

async function read() {
  window.clearTimeout(timer)
  if (document.hidden || reading || !navigator.onLine) return
  reading = true
  try {
    const update = () => (document.hidden || !navigator.onLine ? interval : feed.update())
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

export async function pools(seconds: number) {
  return feed.report(seconds, navigator.onLine && !reconnecting)
}

export async function swaps(id: string, d: Report) {
  return feed.swaps(id, d)
}
