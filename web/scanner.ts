import type { Report, Swap } from '../src/model.ts'
import { BrowserFeed } from './feed.ts'
import { browserHistory } from './history.ts'

export type Snapshot = Pick<Report, 'seconds' | 'block' | 'blockHash' | 'end'>
export type Request =
  | { kind: 'update' }
  | { kind: 'report'; seconds: number; online: boolean }
  | { kind: 'swaps'; pool: string; at: Snapshot }

export interface Result {
  update: { delay: number; hasBlock: boolean }
  report: Report
  swaps: Swap[]
}

export interface Call {
  id: number
  scope: string
  request: Request
}

export type Reply = { id: number; value: Result[keyof Result] } | { id: number; error: string }

let feed: BrowserFeed | undefined

// Keep raw logs, pool metadata and the IndexedDB connection on this side.
// A drilldown needs only the block identity and time bounds of the visible report.
export async function execute({ scope, id, request }: Call): Promise<Reply> {
  try {
    feed ??= new BrowserFeed(undefined, browserHistory(scope))
    switch (request.kind) {
      case 'update':
        return { id, value: { delay: await feed.update(), hasBlock: feed.hasBlock } }
      case 'report':
        return { id, value: feed.report(request.seconds, request.online) }
      case 'swaps':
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
