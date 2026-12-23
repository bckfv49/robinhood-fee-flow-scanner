import { summary, evidence } from '../src/ranking.ts'
import type { Page, Report } from '../src/model.ts'

async function load(): Promise<Page[]> {
  const payload = document.getElementById('recording')!.textContent!
  const bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0))
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Response(stream).json()
}
const snapshot = load()

export async function pools(seconds: number): Promise<Report> {
  return {
    ...summary(await snapshot, seconds),
    mode: 'replay',
    rule: { minBps: 5, minDepth: 1000, minSwaps: 5, window: 300, newOnly: true },
    telegram: false,
    hits: [],
  }
}
export async function swaps(id: string, { seconds, end, block }: Report) {
  return evidence(await snapshot, id, seconds, end, block)
}
