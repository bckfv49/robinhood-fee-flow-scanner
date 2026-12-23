import {
  dynamic,
  explorer,
  name,
  native,
  short,
  type Report,
  type Row,
  type Swap,
} from '../src/model.ts'
import {
  $,
  badge,
  basis,
  clock,
  download,
  escape,
  icon,
  integer,
  line,
  link,
  money,
  pair,
  percent,
  precise,
  shareText,
  change,
  period,
  activeDuration,
} from './format.ts'
import { timeRange } from './market.ts'
import { swaps } from './source.ts'

export function address(label: string, id: string, pool = false) {
  return line(
    escape(label),
    `<span class="address">${pool ? short(id) : link(explorer + '/address/' + id, short(id))}<button aria-label="Copy ${escape(label)}" data-copy="${id}">${icon('copy')}</button></span>`,
  )
}
function tradeList(container: HTMLElement, trades: Swap[], r: Row, d: Report) {
  container.innerHTML = `
    <div class="trade-tools">
      <select id="side" aria-label="Input token"><option value="">Both inputs</option>
      ${r.assets.map((a, i) => `<option value="${i}">${escape(a.symbol)} in</option>`).join('')}</select>
      <select id="trade-sort" aria-label="Sort swaps"><option value="recent">Newest</option><option value="volume">Largest volume</option><option value="yield">Highest yield</option></select>
      <label class="minimum"><span>$</span><input aria-label="Minimum swap volume in dollars" type="number" placeholder="Min. volume" id="minimum" min="0" step="any"></label>
    </div>
    <div class="trade-count"><span id="trade-count" aria-live="polite"></span><button id="export-swaps">${icon('download')}CSV</button></div>
    <div id="trade-list"></div>`
  const list = $('#trade-list')
  const topButton = $<HTMLButtonElement>('#top-only')
  let topOnly = false
  if (topButton) {
    topButton.disabled = !trades.some((s) => s.hash === r.largestTx)
    if (topButton.disabled) {
      topButton.textContent = 'Outside interval'
      topButton.title = 'The top transaction is outside this interval'
    }
    topButton.onclick = () => {
      topOnly = !topOnly
      topButton.setAttribute('aria-pressed', String(topOnly))
      topButton.textContent = topOnly ? 'Clear top tx' : 'Inspect top tx'
      redraw()
    }
  }
  const redraw = () => {
    const side = $<HTMLSelectElement>('#side').value
    const order = $<HTMLSelectElement>('#trade-sort').value
    const min = Math.max(0, Number($<HTMLInputElement>('#minimum').value))
    const result = trades.filter(
      (s) =>
        (!topOnly || s.hash === r.largestTx) &&
        (!side || s.input === Number(side)) &&
        (!min || (s.volume !== null && s.volume >= min)),
    )
    if (order === 'volume') result.sort((a, b) => (b.volume ?? -1) - (a.volume ?? -1))
    if (order === 'yield') result.sort((a, b) => b.bps - a.bps)
    const bps = result.reduce((n, s) => n + s.bps, 0)
    $('#trade-count').textContent =
      integer(result.length) + ' of ' + integer(trades.length) + ' swaps · ' + basis(bps) + ' bp'
    const csv = $<HTMLButtonElement>('#export-swaps')
    csv.disabled = !result.length
    csv.onclick = () =>
      download(
        [
          [
            'chain',
            'source',
            'pool',
            'version',
            'utc',
            'block',
            'tx',
            'log',
            'input',
            'input_address',
            'swap_fee_pips',
            'protocol_pips',
            'volume_usd',
            'lp_usd',
            'depth_usd',
            'yield_bp',
          ],
          ...result.map((s) => [
            4663,
            d.mode,
            r.id,
            r.version,
            new Date(s.time * 1000).toISOString(),
            s.block,
            s.hash,
            s.log,
            r.assets[s.input].symbol,
            r.assets[s.input].address,
            s.fee,
            s.protocol,
            s.volume,
            s.lp,
            s.depth,
            s.bps,
          ]),
        ],
        'swaps-' + r.id.slice(0, 10) + '-' + d.block + '.csv',
      )
    list.textContent = result.length ? '' : 'No swaps match these filters'
    let length = 0
    const more = () => {
      $('#more')?.remove()
      const batch = result.slice(length, length + 40)
      list.insertAdjacentHTML(
        'beforeend',
        batch
          .map(
            (s) => `<div class="trade">
        <div>${link(explorer + '/tx/' + s.hash, clock(s.time))}<small>Log ${s.log} · ${escape(r.assets[s.input].symbol)} in</small>
          <small>${s.hash === r.largestTx ? '<span class="top-tx">Top tx</span> · ' : ''}${basis(s.bps)} bp</small></div>
        <div>${precise(s.lp)} LP<small>${money(s.volume)} volume</small><small>${percent(s.fee)} total · ${percent(s.protocol)} protocol</small></div>
      </div>`,
          )
          .join(''),
      )
      length += batch.length
      if (length < result.length) {
        list.insertAdjacentHTML('beforeend', '<button id="more" class="outlined">More swaps</button>')
        $('#more').onclick = more
      }
    }
    more()
  }
  container.oninput = redraw
  redraw()
}
export async function inspect(
  open: (title: string, html: string) => void,
  d: Report,
  r: Row,
  bin: number | undefined,
  options: {
    saved: boolean
    share: () => void
    compare: () => void
    save: () => boolean
    back?: () => void
  },
) {
  const { start: from, end: to } = bin === undefined ? d : timeRange(d, bin)
  const [a, b] = r.assets
  const share =
    r.concentration === null
      ? 'No fee yield in this window'
      : link(explorer + '/tx/' + r.largestTx!, shareText(r.concentration))
  const previous = r.previousBps === null ? 'Incomplete history' : change(r)
  open(
    'Pool details',
    `
    ${options.back ? `<button id="return">${icon('back')}Back to ${bin === undefined ? 'comparison' : 'interval'}</button>` : ''}
    <div class="detail-pair" title="${escape(name(r))}">${pair(r)}${badge(r.version)}</div>
    <div class="pool-actions">
      <button id="detail-pin" aria-pressed="${options.saved}">${icon('star')}${options.saved ? 'Saved' : 'Save'}</button>
      <button id="detail-compare">${icon('compare')}Compare</button>
      <button id="detail-share">${icon('share')}Share</button>
    </div>
    <div class="scope">Pool totals · ${period(activeDuration(d))} ending ${clock(d.end)} UTC</div>
    <div class="pool-stats">
      <div>Fee yield<strong>${basis(r.bps)} bp</strong></div>
      <div>LP fees<strong>${precise(r.lp)}</strong></div>
      <div>Volume<strong>${money(r.volume)}</strong></div>
      <div>Active depth<strong>${money(r.depth)}</strong></div>
    </div>
    <div class="tx-impact">
      ${line('Top tx share of yield', share)}
      ${r.largestTx ? '<div class="tx-rest"><span>' + basis(Math.max(0, r.bps - r.largestBps)) + ' bp without it</span><button aria-pressed="false" id="top-only" disabled>Inspect top tx</button></div>' : ''}
    </div>
    ${r.hook && r.hook !== native ? '<p>Hook enabled. Only the core swap fee is included.</p>' : ''}
    <details class="contracts"><summary>Pool metrics &amp; contracts</summary>
      ${line('vs. prior ' + period(d.seconds), previous)}
      ${line('Last swap fee', percent(r.lastFee) + (r.fee === dynamic ? ' · dynamic' : ''))}
      ${line('Transactions', integer(r.transactions))}
      ${address(r.version === 4 ? 'Pool ID' : 'Pool', r.id, r.version === 4)}
      ${[a, b].map((asset) => (asset.address === native ? line('ETH', 'Native') : address(asset.symbol, asset.address))).join('')}
      ${r.hook && r.hook !== native ? address('Hook', r.hook) : ''}
    </details>
    <h3>${bin === undefined ? 'Swaps' : 'Swaps · ' + clock(from) + '–' + clock(to) + ' UTC'}</h3>
    <div id="trades">Reading swaps…</div>`,
  )
  if (options.back) $('#return').onclick = options.back
  $('#detail-share').onclick = options.share
  $('#detail-compare').onclick = options.compare
  const pin = $('#detail-pin')
  pin.onclick = () => {
    const saved = options.save()
    pin.setAttribute('aria-pressed', String(saved))
    pin.innerHTML = icon('star') + (saved ? 'Saved' : 'Save')
  }
  const container = $('#trades')
  try {
    const events = await swaps(r.id, d)
    if (!container.isConnected) return
    if (events.length !== r.swaps) throw Error('expired')
    tradeList(
      container,
      events.filter((s) => s.time >= from && s.time <= to),
      r,
      d,
    )
  } catch (error) {
    if (container.isConnected)
      container.textContent =
        error instanceof Error && error.message === 'expired'
          ? 'Report expired. Refresh the list and reopen the pool.'
          : 'Could not load swaps. Reopen this pool to retry.'
  }
}
