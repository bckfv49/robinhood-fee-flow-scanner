import { replay, evidence } from '../src/ranking.ts'
import type { Page, Report } from '../src/model.ts'

async function load(): Promise<Page[]> {
  const payload = document.getElementById('recording')!.textContent!
  const decode = (
    Uint8Array as typeof Uint8Array & { fromBase64?: (s: string) => Uint8Array<ArrayBuffer> }
  ).fromBase64
  const bytes = decode ? decode(payload) : Uint8Array.from(atob(payload), (c) => c.charCodeAt(0))
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Response(stream).json()
}
const snapshot = load()
const reports = new Map<number, Report>()

export async function pools(seconds: number): Promise<Report> {
  const pages = await snapshot
  let report = reports.get(seconds)
  if (!report) {
    report = replay(pages, seconds)
    reports.set(seconds, report)
  }
  return report
}
export async function swaps(id: string, { seconds, end, block }: Report) {
  return evidence(await snapshot, id, seconds, end, block)
}
