import { mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { Reader } from '../src/chain.ts'
import { defaultRule, type Page } from '../src/model.ts'
import { summary } from '../src/ranking.ts'
import { contiguous } from '../web/history.ts'
import { confirmations, endpoints } from '../web/providers.ts'
import { defaultView, select } from '../web/selection.ts'

async function capture(url: string, size: number) {
  const reader = new Reader(url, true, 8500)
  const [height] = await Promise.all([reader.height(), reader.connect()])
  const tip = height - confirmations
  if (!Number.isSafeInteger(tip) || tip < size) throw Error('Invalid chain tip')
  // Read every contract at the confirmed tip. Public nodes may have the logs
  // for an older block without retaining that block's contract state.
  const last = await reader.scan(tip - size + 1, tip)
  const [head, block] = await Promise.all([reader.height(), reader.header(tip)])
  const now = Math.floor(Date.now() / 1000)
  if (
    !Number.isSafeInteger(head) ||
    head - confirmations < tip ||
    block.hash !== last.hash ||
    block.time !== last.end ||
    last.end < now - 60 ||
    last.end > now + 5 ||
    last.end - last.start >= 300
  )
    throw Error('Unstable or stale opening window')

  const pages = contiguous([{ page: last }], 0, head - confirmations, now)
  if (!pages.length) throw Error('Invalid opening data')
  const active = select(
    {
      ...summary(pages, 300, true),
      mode: 'stale',
      rule: defaultRule,
      hits: [],
      telegram: false,
    },
    defaultView(),
  )
  if (!active.some((row) => row.lp !== null && row.lp > 0 && Number.isFinite(row.lp)))
    throw Error('No active pools with priced LP fees')
  console.log(
    'Blocks',
    last.from,
    tip,
    'through',
    new Date(last.end * 1000).toISOString(),
    '·',
    last.swaps.length,
    'swaps ·',
    active.length,
    'active pools',
  )
  return pages
}

async function opening(): Promise<Page[]> {
  // Restart the whole window after a provider failure. Never combine partial runs.
  for (const size of [480, 120]) {
    if (size === 120) await wait(5000)
    for (const url of endpoints) {
      try {
        return await capture(url, size)
      } catch (error) {
        let cause = error
        while (cause instanceof Error && cause.cause) cause = cause.cause
        console.warn(
          'Capture failed at',
          new URL(url).hostname,
          size,
          'blocks',
          cause instanceof Error ? cause.name : 'RPC error',
          cause instanceof Error && 'status' in cause ? cause.status : '',
          cause instanceof Error && 'code' in cause ? cause.code : '',
        )
      }
    }
  }
  throw Error('No verified opening snapshot available')
}

const timeout = setTimeout(() => {
  console.error('Opening capture timed out')
  process.exit(1)
}, 70000)
const pages = await opening().finally(() => clearTimeout(timeout))
const tmp = 'dist/opening-' + process.pid + '.tmp'
await mkdir('dist', { recursive: true })
try {
  await writeFile(tmp, JSON.stringify(pages))
  await rename(tmp, 'dist/opening.json')
} finally {
  await unlink(tmp).catch(() => {})
}
