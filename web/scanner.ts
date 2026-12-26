import { replay, evidence } from '../src/ranking.ts'
import { windows, type Report, type Swap, type Page } from '../src/model.ts'
import { downloadHistory } from './backfill.ts'
import { BrowserFeed } from './feed.ts'
import { browserHistory } from './history.ts'

export type Snapshot = Pick<Report, 'seconds' | 'block' | 'blockHash' | 'end' | 'from' | 'archived'>
export type Request =
  | { kind: 'preload'; anchor?: number; hash?: Report['blockHash'] }
  | { kind: 'update' }
  | { kind: 'history'; seconds: number }
  | { kind: 'swaps'; pool: string; at: Snapshot }

export interface Result {
  update: { delay: number; reports: Report[] }
  history: Report[]
  preload: Report[]
  swaps: Swap[]
}

export interface Call {
  id: number
  scope: string
  request: Request
}

export type Reply = { id: number; value: Result[keyof Result] } | { id: number; error: string }

let feed: BrowserFeed | undefined
let loading: Promise<Page[]> | undefined

// Send all periods in one message. Shared rows for short histories are
// cloned only once, and a switch never has to wait on this worker.
function reports(feed: BrowserFeed) {
  return feed.hasBlock ? windows.map((seconds) => feed.report(seconds, true)) : []
}

// Keep raw logs, pool metadata and the IndexedDB connection on this side.
// A drilldown needs only the block identity and time bounds of the visible report.
export async function execute({ scope, id, request }: Call): Promise<Reply> {
  try {
    feed ??= new BrowserFeed(undefined, browserHistory(scope))
    switch (request.kind) {
      case 'preload': {
        const archive = await (loading ??= feed.preload(request.anchor))
        return {
          id,
          value:
            archive.length && archive.at(-1)!.hash !== request.hash
              ? windows.map((seconds) => ({ ...replay(archive, seconds), archived: true }))
              : [],
        }
      }
      case 'update':
        return { id, value: { delay: await feed.update(), reports: reports(feed) } }
      case 'history':
        return { id, value: (await feed.extend(request.seconds)) ? reports(feed) : [] }
      case 'swaps':
        if (request.at.archived) {
          const { blockHash, seconds, end, block } = request.at
          // A returning visitor with a recent hour on disk may have skipped this file.
          const pending = loading
          let archive = await pending?.catch(() => [])
          // Pages may serve an older archive during a rollout. Revalidate it
          // on demand and never show transactions for a different snapshot.
          if (archive?.at(-1)?.hash !== blockHash) {
            if (pending === loading) loading = downloadHistory()
            archive = await loading!
          }
          if (!archive || archive.at(-1)?.hash !== blockHash) throw Error('expired')
          return { id, value: evidence(archive, request.pool, seconds, end, block) }
        }
        return { id, value: feed.swaps(request.pool, request.at) }
    }
  } catch (error) {
    return {
      id,
      error: error instanceof Error && error.message === 'expired' ? 'expired' : 'Scanner unavailable',
    }
  }
}

if (typeof document === 'undefined') {
  self.onmessage = async ({ data }: MessageEvent<Call>) => self.postMessage(await execute(data))
}
