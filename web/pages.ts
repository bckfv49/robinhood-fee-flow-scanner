import type { Report } from '../src/model.ts'
import { BrowserFeed } from './feed.ts'

const feed = new BrowserFeed()
let reading = false
let reconnecting = !navigator.onLine
let timer: number
const notify = () => window.dispatchEvent(new Event('feedchange'))

async function read() {
  window.clearTimeout(timer)
  if (document.hidden || reading || !navigator.onLine) return
  reading = true
  try {
    const delay = await feed.update()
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
