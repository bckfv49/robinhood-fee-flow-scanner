import { activity } from './market.ts'
import { dynamic, name, type Row, type Report } from '../src/model.ts'
import {
  $,
  badge,
  basis,
  change,
  escape,
  icon,
  integer,
  money,
  pair,
  percent,
  period,
  shareText,
} from './format.ts'
import { columns, keys, type View, delta } from './selection.ts'

const perPage = 15
// Keep only a few pages of reusable DOM. A new immutable Row invalidates its metrics.
const cache = new Map<string, { row: Row; node: HTMLTableRowElement }>()
const cacheSize = keys.length * perPage
let previousOrder = ''
function heading({ order, desc }: View) {
  const key = order + (desc ? 'desc' : 'asc')
  if (previousOrder === key) return
  previousOrder = key
  const head = $('#head')
  if (!head.firstElementChild) {
    const sortable = keys
      .map(
        (k) =>
          `<th class="${k}"><button data-sort="${k}" ${k === 'concentration' ? 'title="Share of fee yield from the largest transaction"' : ''}>${columns[k]}${icon('both')}</button></th>`,
      )
      .join('')
    head.innerHTML = `<tr><th class="favorite"><span class="sr">Save</span></th><th>Pool</th><th class="activity" title="Fee yield over time, scaled to each pool’s peak">Activity</th><th class="tier">Swap fee</th>${sortable}<th class="go"></th></tr>`
  }
  const old = head.querySelector<HTMLElement>('[aria-sort]')
  if (old) {
    old.removeAttribute('aria-sort')
    old.querySelector('svg')!.outerHTML = icon('both')
  }
  const current = head.querySelector<HTMLElement>('.' + order)!
  current.setAttribute('aria-sort', desc ? 'descending' : 'ascending')
  current.querySelector('svg')!.outerHTML = icon(desc ? 'down' : 'up')
}

export function updatePin(id: string, active: boolean) {
  const item = cache.get(id)
  if (!item) return
  const button = item.node.querySelector('button')!
  button.setAttribute('aria-pressed', String(active))
  button.setAttribute('aria-label', (active ? 'Remove ' : 'Save ') + name(item.row))
}

function createRow(r: Row, active: boolean) {
  const node = document.createElement('tr')
  node.dataset.row = r.id
  node.innerHTML = `
    <td class="favorite"><button aria-label="${active ? 'Remove' : 'Save'} ${escape(name(r))}" data-pin="${r.id}" aria-pressed="${active}">${icon('star')}</button></td>
    <td><button class="pair" data-id="${r.id}">${pair(r)}${badge(r.version)}</button></td>
    <td class="activity" title="Fee yield over time, scaled to this pool’s peak"></td>
    <td class="tier" title="Latest swap fee"></td>
    <td class="volume"></td><td class="depth"></td><td class="swaps"></td><td class="lp"></td>
    <td class="concentration" title="Largest transaction’s share of fee yield"></td>
    <td class="bps"></td><td class="go">${icon('right')}</td>`
  return node
}

function rowNode(r: Row, active: boolean, report: Report) {
  const previous = cache.get(r.id)
  cache.delete(r.id)
  if (previous?.row === r) {
    cache.set(r.id, previous)
    return previous.node
  }
  const reusable =
    previous &&
    previous.row.version === r.version &&
    previous.row.assets.every(
      (asset, i) => asset.address === r.assets[i]!.address && asset.symbol === r.assets[i]!.symbol,
    )
  const node = reusable ? previous.node : createRow(r, active)
  const old = reusable ? previous.row : undefined
  const cell = (key: string) => node.querySelector<HTMLTableCellElement>('td.' + key)!
  if (!old || old.fee !== r.fee || old.lastFee !== r.lastFee)
    cell('tier').textContent = percent(r.lastFee) + (r.fee === dynamic ? ' *' : '')
  if (!old || old.volume !== r.volume) cell('volume').textContent = money(r.volume)
  if (!old || old.depth !== r.depth) cell('depth').textContent = money(r.depth)
  if (!old || old.swaps !== r.swaps) cell('swaps').textContent = integer(r.swaps)
  if (!old || old.lp !== r.lp) cell('lp').textContent = money(r.lp)
  if (!old || old.concentration !== r.concentration)
    cell('concentration').innerHTML =
      `<span class="tx-share"><span class="track"><i style="width:${r.concentration ?? 0}%"></i></span>${shareText(r.concentration)}</span>`

  // Bucket boundaries and change labels depend on the selected time window.
  cell('activity').innerHTML = activity(r, report)
  const diff = delta(r)
  const movement =
    diff === null
      ? ''
      : `<small title="Change in basis points vs. prior ${period(report.seconds)}" class="movement ${diff > 0 ? 'gain' : diff < 0 ? 'loss' : ''}">${change(r)}</small>`
  cell('bps').innerHTML =
    `${basis(r.bps)} <span>bp</span>${movement}<small class="compact-tx">Top tx ${shareText(r.concentration)}</small>`
  cache.set(r.id, { row: r, node })
  if (cache.size > cacheSize) cache.delete(cache.keys().next().value!)
  return node
}

function pagination(start: number, length: number) {
  const bar = $('#pagination')
  bar.hidden = !length
  if (!length) return
  if (!bar.firstElementChild) {
    bar.innerHTML = `<span></span>
    <button aria-label="Previous page" data-page="-1">${icon('left')}</button>
    <button aria-label="Next page" data-page="1">${icon('right')}</button>`
  }
  const end = Math.min(start + perPage, length)
  const label = `${start + 1}–${end} of ${length} pools`
  if (bar.firstElementChild!.textContent !== label) bar.firstElementChild!.textContent = label
  const [back, next] = bar.querySelectorAll('button')
  back!.disabled = !start
  next!.disabled = end >= length
}

export function renderRows(visible: Row[], view: View, pins: Set<string>, report: Report) {
  view.page = Math.min(view.page, Math.max(0, Math.ceil(visible.length / perPage) - 1))
  const start = view.page * perPage
  heading(view)
  const body = $('#rows')
  // Adopt the rows already painted from HTML only for that exact time window.
  const source = report.blockHash + '/' + report.from + '/' + report.seconds
  if (report.opening && body.dataset.source === source && !cache.size && body.children.length) {
    const byId = new Map(report.rows.map((r) => [r.id, r]))
    for (const node of body.querySelectorAll('tr')) {
      const row = byId.get(node.dataset.row as Row['id'])
      if (row) {
        cache.set(row.id, { row, node })
        if (pins.has(row.id)) updatePin(row.id, true)
      }
    }
  }
  if (report.opening) body.dataset.source = source
  const nodes = visible.slice(start, start + perPage).map((r) => rowNode(r, pins.has(r.id), report))
  const keep = new Set<Element>(nodes)
  for (const node of Array.from(body.children)) if (!keep.has(node)) node.remove()
  for (const [i, node] of nodes.entries()) {
    const current = body.children.item(i)
    if (current !== node) body.insertBefore(node, current)
  }
  pagination(start, visible.length)
}
