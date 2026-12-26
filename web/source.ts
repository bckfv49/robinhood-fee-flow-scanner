import type { Report, Swap } from '../src/model.ts'

async function read<T>(path: string): Promise<T> {
  const response = await fetch(path, { signal: AbortSignal.timeout(8000) })
  if (response.status === 409) throw Error('expired')
  if (!response.ok) throw Error('Scanner unavailable')
  return (await response.json()) as T
}

export const pools = (seconds: number, _current?: Report) =>
  read<Report>('/api/pools?seconds=' + seconds)
export const swaps = (id: string, report: Report) => {
  const params = new URLSearchParams({
    id,
    seconds: String(report.seconds),
    end: String(report.end),
    block: String(report.block),
    hash: report.blockHash ?? '',
  })
  return read<Swap[]>('/api/swaps?' + params)
}
