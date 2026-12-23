import { mkdir, rename, writeFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { setTimeout as wait } from 'node:timers/promises'
import { Reader, Reorg } from '../src/chain.ts'
import type { Page } from '../src/model.ts'

const reader = new Reader(process.env.RPC_URL)
await reader.connect()
await mkdir('data', { recursive: true })
const pages: Page[] = []
let cursor = (await reader.height()) - 350
let failures = 0
while (!pages.length || pages.at(-1)!.end - pages[0]!.start < 905) {
  try {
    const to = Math.min((await reader.height()) - 32, cursor + 399)
    if (to < cursor + 95) {
      await wait(4000)
      continue
    }
    const page = await reader.scan(cursor, to, pages.at(-1)?.hash)
    pages.push(page)
    cursor = to + 1
    console.log(
      page.from,
      page.to,
      page.end - pages[0]!.start,
      'seconds',
      page.swaps.length,
      'swaps',
      page.excluded,
      'excluded',
      page.unpriced,
      'unpriced',
    )
    failures = 0
  } catch (e) {
    if (e instanceof Reorg || ++failures >= 5)
      throw Error('Capture stopped. Check RPC availability and start again.')
    console.error('Page failed. Retrying in 8s.')
    await wait(8000)
  }
}
await writeFile('data/capture.tmp', gzipSync(JSON.stringify(pages)))
await rename('data/capture.tmp', 'data/mainnet.json.gz')
