import type { Report, Swap } from '../src/model.ts'

async function read<T>(path: string): Promise<T> {
  const response = await fetch(path, { signal: AbortSignal.timeout(8000) })
  if (!response.ok) throw Error('Scanner unavailable')
  return (await response.json()) as T
}

export const pools = (seconds: number) => read<Report>('/api/pools?seconds=' + seconds)
export const swaps = (id: string, seconds: number, end: number) =>
  read<Swap[]>('/api/swaps?id=' + id + '&seconds=' + seconds + '&end=' + end)
