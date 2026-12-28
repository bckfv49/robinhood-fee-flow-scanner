import { maxGap } from './providers.ts'
import { historySeconds, type Hex, type Page } from '../src/model.ts'

// Shared by tabs on this installation. Only public block data goes into this store.
export interface Batch {
  page: Page
  parent?: Hex
}
export interface HistoryStore {
  load(after: number): Promise<Batch[]>
  save(batch: Batch): Promise<void>
}

const maxAge = 180
const hourMaxAge = 600

// A complete cached hour is worth reconnecting across a longer absence.
// It still needs a matching head and a continuous path to the live block.
export function recentHour(first: Page, last: Page, now = Date.now() / 1000) {
  return last.end - first.start >= 3600 && last.end >= now - hourMaxAge && last.end <= now + 5
}
const numeric = (v: number | null) => v === null || (Number.isFinite(v) && v >= 0)
const address = (h: unknown) => typeof h === 'string' && /^0x[0-9a-f]{40}$/.test(h)
const hash = (h: unknown) => typeof h === 'string' && /^0x[0-9a-f]{64}$/.test(h)

function valid(p: Page) {
  if (
    !Number.isSafeInteger(p.from) ||
    !Number.isSafeInteger(p.to) ||
    p.from < 1 ||
    p.to < p.from ||
    !Number.isSafeInteger(p.start) ||
    !Number.isSafeInteger(p.end) ||
    p.start > p.end ||
    p.start < 1 ||
    !numeric(p.eth) ||
    !Number.isSafeInteger(p.excluded) ||
    !Number.isSafeInteger(p.unpriced) ||
    (p.parent !== undefined && !hash(p.parent)) ||
    !hash(p.hash)
  )
    return false
  const ids = new Set<Hex>()
  for (const pool of p.pools) {
    if (
      !(pool.version === 3 ? address(pool.id) : hash(pool.id)) ||
      !Number.isSafeInteger(pool.fee) ||
      (pool.created !== undefined && !Number.isSafeInteger(pool.created)) ||
      ![3, 4].includes(pool.version) ||
      pool.assets.length !== 2 ||
      pool.assets.some(
        (a) =>
          !address(a.address) ||
          typeof a.symbol !== 'string' ||
          !/^(?:[a-zA-Z0-9._$+-]{1,16}|0x[0-9a-f]{4}…[0-9a-f]{4})$/.test(a.symbol),
      ) ||
      (pool.hook !== undefined && !address(pool.hook))
    )
      return false
    ids.add(pool.id)
  }
  return p.swaps.every((s, i) => {
    const prev = p.swaps[i - 1]
    if (
      prev &&
      (prev.time > s.time || prev.block > s.block || (prev.block === s.block && prev.log >= s.log))
    )
      return false
    return (
      ids.has(s.pool) &&
      hash(s.hash) &&
      Number.isSafeInteger(s.log) &&
      Number.isSafeInteger(s.time) &&
      s.time >= p.start &&
      s.time <= p.end &&
      Number.isSafeInteger(s.block) &&
      s.block >= p.from &&
      s.block <= p.to &&
      (s.input === 0 || s.input === 1) &&
      numeric(s.lp) &&
      numeric(s.depth) &&
      numeric(s.volume) &&
      Number.isFinite(s.bps) &&
      s.bps >= 0 &&
      Number.isFinite(s.fee) &&
      Number.isFinite(s.protocol)
    )
  })
}

// A downloaded range can only extend an already verified suffix. Check
// every boundary including equal timestamps on consecutive blocks.
export function linked(older: Page, newer: Page) {
  return older.to + 1 === newer.from && older.hash === newer.parent && older.end <= newer.start
}

export function validArchive(pages: Page[]) {
  return (
    Array.isArray(pages) &&
    pages.length > 0 &&
    pages.every((p, i) => valid(p) && !!p.parent && (i === 0 || linked(pages[i - 1]!, p)))
  )
}

// Walk backward from the newest head. An older tab may have used different batch boundaries.
export function contiguous(batches: Batch[], after: number, tip: number, now: number) {
  if (!batches.length) return []
  const byEnd = new Map(batches.map((b) => [b.page.to, b]))
  let last: Batch | undefined = batches.at(-1)
  if (
    !last ||
    last.page.to > tip ||
    last.page.to <= after ||
    tip - last.page.to > maxGap ||
    last.page.end < now - hourMaxAge ||
    last.page.end > now + 45
  )
    return []
  const head = last.page
  const catchUp = tip - head.to > 1800 || head.end < now - maxAge
  if (catchUp && (after || tip === head.to || !recentHour(batches[0]!.page, head, now))) return []
  const result: Page[] = []
  while (last) {
    const p: Page = last.page
    if (p.from <= after || p.end < now - historySeconds || !valid(p)) break
    result.push(p)
    const prev: Batch | undefined = byEnd.get(p.from - 1)
    if (!prev || (p.parent ?? last.parent) !== prev.page.hash || prev.page.end > p.start) break
    last = prev
  }
  // A gap or a corrupt page may have cut the candidate hour short.
  if (catchUp && (!result.length || !recentHour(result.at(-1)!, head, now))) return []
  return result.reverse()
}

export function browserHistory(name: string): HistoryStore {
  let pending: Promise<IDBDatabase> | undefined
  function open() {
    if (!pending)
      pending = new Promise((resolve, reject) => {
        const req = indexedDB.open(name, 1)
        req.onupgradeneeded = () => {
          const store = req.result.createObjectStore('blocks', { keyPath: 'page.to' })
          store.createIndex('end', 'page.end')
        }
        req.onerror = req.onblocked = () => reject(Error('Storage unavailable'))
        req.onsuccess = () => {
          req.result.onversionchange = () => req.result.close()
          resolve(req.result)
        }
      })
    return pending
  }
  return {
    async load(after) {
      const connection = await open()
      return new Promise((resolve, reject) => {
        const store = connection.transaction('blocks').objectStore('blocks')
        const read = () => {
          const req = store.getAll(IDBKeyRange.lowerBound(after, true))
          req.onsuccess = () => resolve(req.result)
          req.onerror = () => reject(req.error)
        }
        // A returning visitor may have a full but expired database. Check just
        // the time index before deserializing two hours of transactions.
        if (after) return read()
        const latest = store
          .index('end')
          .getKey(IDBKeyRange.lowerBound(Math.floor(Date.now() / 1000) - hourMaxAge))
        latest.onsuccess = () => (latest.result === undefined ? resolve([]) : read())
        latest.onerror = () => reject(latest.error)
      })
    },
    async save(batch) {
      const connection = await open()
      return new Promise((resolve, reject) => {
        const tx = connection.transaction('blocks', 'readwrite')
        const store = tx.objectStore('blocks')
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error)
        store.put(batch)
        const cursor = store
          .index('end')
          .openKeyCursor(IDBKeyRange.upperBound(batch.page.end - historySeconds, true))
        cursor.onsuccess = () => {
          if (!cursor.result) return
          store.delete(cursor.result.primaryKey)
          cursor.result.continue()
        }
      })
    },
  }
}
