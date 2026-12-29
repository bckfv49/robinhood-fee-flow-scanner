import { explorer, name, type Hex, type Hit, type Row, type Rule } from './model.ts'

export function crossings(rows: Row[], rule: Rule, previous: Set<Hex>, firstBlock: number) {
  const ceiling = rule.maxConcentration ?? 100
  const matching = rows.filter(
    (r) =>
      r.bps >= rule.minBps &&
      r.swaps >= rule.minSwaps &&
      r.depth !== null &&
      r.depth >= rule.minDepth &&
      (ceiling === 100 || (r.concentration !== null && r.concentration <= ceiling)) &&
      (!rule.newOnly || (r.created !== undefined && r.created >= firstBlock)),
  )
  return {
    current: new Set(matching.map((p) => p.id)),
    entered: matching.filter((p) => !previous.has(p.id)),
  }
}

const pendingLifetime = 300

export class Alerts {
  above = new Set<Hex>()
  recent = new Map<Hex, number>()
  history: Hit[] = []
  pending = new Map<Hex, { row: Row; time: number }>()
  ready = false

  update(rows: Row[], rule: Rule, time: number, firstBlock: number) {
    const { entered, current } = crossings(rows, rule, this.above, firstBlock)
    this.above = current
    for (const [id, t] of this.recent) if (time - t >= 1800) this.recent.delete(id)
    for (const [id, p] of this.pending)
      if (!current.has(id) || time - p.time > pendingLifetime) this.pending.delete(id)
    // Baseline the first catch-up page. Never broadcast a backlog on startup.
    if (this.ready)
      for (const row of entered) {
        if (this.recent.has(row.id)) continue
        this.recent.set(row.id, time)
        this.history.unshift({ id: row.id, pair: name(row), version: row.version, time, bps: row.bps })
        this.pending.set(row.id, { row, time })
      }
    this.ready = true
    this.history.length = Math.min(50, this.history.length)
  }
}

export function alertDelivery(
  pending: () => Alerts['pending'],
  db: { claim(id: Hex): Promise<boolean>; release(id: Hex): Promise<void> },
  send: (row: Row) => Promise<void>,
  signal: AbortSignal,
) {
  let active: Promise<void> | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  signal.addEventListener('abort', () => clearTimeout(retry), { once: true })

  async function release(id: Hex) {
    try {
      await db.release(id)
    } catch {
      console.error('Could not release alert claim')
    }
  }

  async function flushAlerts() {
    const queue = pending()
    for (const [id, p] of [...queue].slice(0, 3)) {
      // A reorg can replace the queue. A stalled chain must not extend the retry window.
      function eligible() {
        if (signal.aborted || pending().get(id) !== p) return false
        if (Math.floor(Date.now() / 1000) - p.time <= pendingLifetime) return true
        queue.delete(id)
        return false
      }
      if (!eligible()) continue
      let claimed = false
      try {
        claimed = await db.claim(id)
        if (claimed) {
          if (!eligible()) {
            await release(id)
            continue
          }
          await send(p.row)
        }
        if (queue.get(id) === p) queue.delete(id)
      } catch {
        // Move failed sends behind new crossings.
        if (queue.get(id) === p) {
          queue.delete(id)
          queue.set(id, p)
        }
        if (claimed) {
          await release(id)
          console.error('Telegram delivery failed. Retrying while the pool qualifies.')
        } else console.error('Delivery queue unavailable')
      }
    }
  }

  function schedule() {
    if (signal.aborted || active || retry || !pending().size) return
    active = flushAlerts().finally(() => {
      active = undefined
      if (!signal.aborted && pending().size)
        retry = setTimeout(() => {
          retry = undefined
          schedule()
        }, 1500)
    })
  }
  return { schedule, inFlight: () => active }
}

export const message = (row: Row, rule: Rule) =>
  [
    'Robinhood Chain · Uniswap v' + row.version,
    name(row) + ' · ' + row.bps.toFixed(2) + ' bp in ' + rule.window / 60 + 'm',
    row.swaps + ' swaps · ~$' + row.depth?.toFixed(2) + ' modeled depth',
    row.transactions +
      ' transactions' +
      (row.concentration === null
        ? ''
        : ' · largest contributed ' + row.concentration.toFixed(1) + '% of yield'),
    'Estimated LP fees only. Excludes gas and price risk.',
    row.id,
    ...(row.created ? [explorer + '/block/' + row.created] : []),
  ].join('\n')

export async function telegram(text: string, token: string, chatId: string, send = fetch) {
  const result = await send('https://api.telegram.org/bot' + token + '/sendMessage', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, link_preview_options: { is_disabled: true } }),
    signal: AbortSignal.timeout(6000),
  })
  if (!result.ok || !((await result.json()) as { ok?: boolean }).ok)
    throw Error('Telegram delivery failed')
}
