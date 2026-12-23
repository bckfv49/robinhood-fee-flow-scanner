import { mkdir, rename, writeFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { Reader } from '../src/chain.ts'
import type { Page } from '../src/model.ts'

const reader = new Reader(process.env.RPC_URL)
await reader.connect()
const height = Number(process.argv[2] ?? (await reader.height()) - 40)
const count = Number(process.argv[3] ?? 10000)
if (!Number.isSafeInteger(height) || !Number.isSafeInteger(count) || count <= 0 || height < count - 1)
  throw Error('Expected end block and positive block count')
const pages: Page[] = []
for (let from = height - count + 1; from <= height; from += 1000) {
  const page = await reader.scan(from, Math.min(height, from + 999), pages.at(-1)?.hash)
  console.log(
    from,
    page.to,
    page.end - page.start,
    'seconds',
    page.swaps.length,
    'swaps',
    page.excluded,
    'excluded',
    page.unpriced,
    'unpriced',
  )
  pages.push(page)
}
await mkdir('data', { recursive: true })
await writeFile('data/capture.tmp', gzipSync(JSON.stringify(pages), { level: 9 }))
await rename('data/capture.tmp', 'data/mainnet.json.gz')
console.log('Saved', pages[0]!.from, height, new Date(pages.at(-1)!.end * 1000).toISOString())
