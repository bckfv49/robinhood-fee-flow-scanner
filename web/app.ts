import {
  $,
  badge,
  basis,
  clock,
  csv,
  date,
  decorate,
  escape,
  icon,
  integer,
  line,
  link,
  money,
  pair,
  percent,
  precise,
} from './format.ts'
import {
  bucketCount,
  dynamic,
  explorer,
  factory,
  manager,
  name,
  native,
  short,
  type Report,
  type Row,
} from '../src/model.ts'
import { draw } from './chart.ts'
import { pools, swaps } from './source.ts'

decorate()
const dialog = $<HTMLDialogElement>('dialog')
const body = $('#body')
const query = $<HTMLInputElement>('#query')
const perPage = 15
let data: Report | undefined,
  visible: Row[] = []
let seconds = 300,
  metric = 0,
  version = 0,
  page = 0,
  watching = false
let minSwaps = 3,
  minDepth = 1000,
  minBps = 0,
  newOnly = false
const pins = new Set<string>()
try {
  for (const id of JSON.parse(localStorage.getItem('pools') ?? '[]'))
    if (typeof id === 'string') pins.add(id)
} catch {}
const columns = {
  volume: 'Volume',
  depth: 'Active depth',
  swaps: 'Swaps',
  lp: 'LP fees',
  bps: 'Fee yield',
}
type Key = keyof typeof columns
const keys = Object.keys(columns) as Key[]
let order: Key = 'bps',
  desc = true,
  toastTimer: number,
  sequence = 0

function toast(text: string) {
  ;(dialog.open ? dialog : document.body).append($('#toast'))
  $('#toast').textContent = text
  $('#toast').hidden = false
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => ($('#toast').hidden = true), 2400)
}
function open(title: string, html: string) {
  $('#dialog-title').textContent = title
  body.innerHTML = html
  dialog.showModal()
  body.scrollTop = 0
}
$('#close').onclick = () => dialog.close()
dialog.onclick = (e) => {
  if (e.target === dialog && e.clientX < dialog.getBoundingClientRect().left) dialog.close()
}
function choose(group: string, active: number) {
  for (const node of document.querySelectorAll<HTMLButtonElement>('[data-' + group + ']'))
    node.setAttribute('aria-pressed', String(Number(node.dataset[group]) === active))
}
function reset() {
  page = 0
  render()
}
function clear() {
  minSwaps = minDepth = minBps = version = 0
  newOnly = false
  query.value = ''
  reset()
}
function switchTab(saved: boolean) {
  if (watching === saved) return
  watching = saved
  minDepth = watching ? 0 : 1000
  minSwaps = watching ? 0 : 3
  minBps = version = 0
  newOnly = false
  query.value = ''
  reset()
}
$('#scanner').onclick = () => switchTab(false)
$('#pins').onclick = () => switchTab(true)
function pin(id: string) {
  if (pins.has(id)) pins.delete(id)
  else pins.add(id)
  try {
    localStorage.setItem('pools', JSON.stringify([...pins]))
  } catch {
    toast('Saved for this session only')
  }
  render()
}
function header() {
  if (!data) return
  const d = data
  const label = { replay: 'Snapshot', live: 'Live', syncing: 'Syncing', stale: 'RPC interrupted' }[
    d.mode
  ]
  $('#title').textContent = watching ? 'Watchlist' : 'Pool scanner'
  $('#pin-count').textContent = pins.size ? String(pins.size) : ''
  $('#pins').setAttribute('aria-pressed', String(watching))
  $('#scanner').setAttribute('aria-pressed', String(!watching))
  $('#status').innerHTML =
    `<span class="mode ${d.mode}">${d.mode === 'live' ? '<i></i>' : icon('clock')}${label}</span>` +
    (d.end
      ? `<span class="dot">·</span>${d.mode === 'replay' ? date(d.end) + ' ' : ''}${clock(d.end)} UTC<span class="block">Block ${integer(d.block)}</span>`
      : '')
  const note = $('#notice')
  note.textContent =
    d.mode === 'stale'
      ? 'RPC unavailable. Showing the last indexed block while the scanner retries.'
      : !d.end
        ? 'Checking Uniswap pool contracts and indexing recent blocks…'
        : d.end - d.start + 1 < seconds
          ? 'Partial window · ' +
            integer(d.end - d.start + 1) +
            ' of ' +
            integer(seconds) +
            ' seconds indexed'
          : ''
  note.hidden = !note.textContent
  choose('version', version)
  choose('window', seconds)
  choose('metric', metric)
}
function render() {
  if (!data) return
  header()
  const term = query.value.toLowerCase().trim()
  visible = data.rows.filter(
    (r) =>
      (!watching || pins.has(r.id)) &&
      (!version || r.version === version) &&
      (!newOnly || (r.created !== undefined && r.created >= data!.from)) &&
      r.bps >= minBps &&
      r.swaps >= minSwaps &&
      (!minDepth || (r.depth !== null && r.depth >= minDepth)) &&
      (!term ||
        [r.id, ...r.assets.flatMap((a) => [a.symbol, a.address]), name(r).replaceAll(' ', '')].some(
          (s) => s.toLowerCase().includes(term),
        )),
  )
  visible.sort((a, b) => {
    const x = a[order],
      y = b[order]
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1
    return (desc ? y - x : x - y) || b.swaps - a.swaps
  })
  $('#applied').textContent = String([minDepth, minSwaps, minBps, newOnly].filter(Boolean).length || '')
  $('#count').textContent = integer(visible.length)
  $<HTMLButtonElement>('#export').disabled = !visible.length
  draw(visible, data, metric, interval)
  table()
}
function table() {
  page = Math.min(page, Math.max(0, Math.ceil(visible.length / perPage) - 1))
  const start = page * perPage
  const fields = keys
    .map(
      (k) =>
        `<th class="${k}" ${k === order ? 'aria-sort="' + (desc ? 'descending' : 'ascending') + '"' : ''}><button data-sort="${k}">${columns[k]}${icon(k === order ? (desc ? 'down' : 'up') : 'both')}</button></th>`,
    )
    .join('')
  $('#head').innerHTML =
    `<tr><th class="favorite"><span class="sr">Save</span></th><th>Pool</th><th class="tier">Swap fee</th>${fields}<th class="go"></th></tr>`
  $('#rows').innerHTML = visible
    .slice(start, start + perPage)
    .map((r) => {
      const active = pins.has(r.id)
      return `<tr data-row="${r.id}">
      <td class="favorite"><button aria-label="${active ? 'Remove' : 'Save'} ${escape(name(r))}" data-pin="${r.id}" aria-pressed="${active}">${icon('star')}</button></td>
      <td><button class="pair" data-id="${r.id}">${pair(r)}${badge(r.version)}</button></td>
      <td class="tier" title="Latest swap fee">${percent(r.lastFee)}${r.fee === dynamic ? ' *' : ''}</td>
      <td class="volume">${money(r.volume)}</td><td class="depth">${money(r.depth)}</td>
      <td class="swaps">${integer(r.swaps)}</td><td class="lp">${money(r.lp)}</td>
      <td class="bps">${basis(r.bps)} <span>bp</span></td><td class="go">${icon('right')}</td>
    </tr>`
    })
    .join('')
  $('#empty').hidden = !!visible.length
  $('#empty').innerHTML = !data?.end
    ? 'Waiting for completed blocks'
    : watching && !pins.size
      ? 'Use the star beside a pool to save it here'
      : (watching ? 'No saved pools traded in this selection' : 'No pools match this selection') +
        '<button id="clear">Clear filters</button>'
  $('#pagination').innerHTML = !visible.length
    ? ''
    : `<span>${start + 1}–${Math.min(start + perPage, visible.length)} of ${visible.length} pools</span>
    <button aria-label="Previous page" data-page="-1" ${page ? '' : 'disabled'}>${icon('left')}</button>
    <button aria-label="Next page" data-page="1" ${start + perPage >= visible.length ? 'disabled' : ''}>${icon('right')}</button>`
}
query.oninput = reset
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && !dialog.open && document.activeElement !== query && !e.ctrlKey && !e.metaKey) {
    e.preventDefault()
    query.focus()
  }
})
document.addEventListener('click', (e) => {
  const target = e.target as Element
  const btn = target.closest('button')
  if (!btn) {
    const row = target.closest<HTMLElement>('[data-row]')
    if (row) void detail(row.dataset.row!)
    return
  }
  const d = btn.dataset
  if (d.window) {
    seconds = Number(d.window)
    page = 0
    void refresh()
  }
  if (d.version) {
    version = Number(d.version)
    reset()
  }
  if (d.metric) {
    metric = Number(d.metric)
    render()
  }
  if (d.page) {
    page += Number(d.page)
    table()
    $('.table-tools').scrollIntoView()
  }
  if (d.sort) {
    desc = order === d.sort ? !desc : true
    order = d.sort as Key
    page = 0
    render()
    $('[data-sort=' + order + ']').focus({ preventScroll: true })
  }
  if (d.pin) {
    pin(d.pin)
    document
      .querySelector<HTMLButtonElement>('[data-pin="' + d.pin + '"]')
      ?.focus({ preventScroll: true })
  }
  if (d.id) void detail(d.id, d.bin ? Number(d.bin) : undefined)
  if (d.copy)
    void navigator.clipboard.writeText(d.copy).then(
      () => toast('Copied'),
      () => toast('Clipboard unavailable'),
    )
  if (btn.id === 'clear') clear()
})
function interval(index: number) {
  const d = data!
  const step = d.seconds / bucketCount,
    end = d.end - d.seconds + (index + 1) * step
  const entries = visible
    .map((r) => ({ r, bin: r.series.find((b) => b[0] === index) }))
    .filter((x) => x.bin)
    .sort((a, b) => b.bin![metric + 1]! - a.bin![metric + 1]!)
  open(
    'Interval activity',
    `<p>${date(end)} · ${clock(end - step + 1)}–${clock(end)} UTC</p>
    <p>Open a pool to inspect its swaps in this interval.</p>` +
      (entries
        .map(
          ({ r, bin }) => `<button class="result" data-id="${r.id}" data-bin="${index}">${pair(r)}
      <span>${metric === 2 ? integer(bin![3]) + ' swaps' : money(r.lp === null ? null : bin![metric + 1]!)}</span>${icon('right')}</button>`,
        )
        .join('') || '<p>No matching swaps</p>'),
  )
}
function address(label: string, id: string, pool = false) {
  return line(
    label,
    `<span class="address">${pool ? short(id) : link(explorer + '/address/' + id, short(id))}<button aria-label="Copy ${escape(label)}" data-copy="${id}">${icon('copy')}</button></span>`,
  )
}
let detailId = 0
async function detail(id: string, bin?: number) {
  const d = data!,
    r = d.rows.find((p) => p.id === id)
  if (!r) return
  const thisDetail = ++detailId
  const width = d.seconds / bucketCount
  const end = bin === undefined ? d.end : d.end - d.seconds + (bin + 1) * width
  open(
    'Pool details',
    `<div class="detail-pair">${pair(r)}${badge(r.version)}</div>
    <p>Window ending ${clock(d.end)} UTC · ${Math.min(d.seconds, d.end - d.start + 1)} seconds</p>
    ${line('Fee yield', basis(r.bps) + ' bp')}${line('Latest swap fee', percent(r.lastFee) + (r.fee === dynamic ? ' · dynamic' : ''))}
    ${line('Active depth', money(r.depth))}${line('LP fees', precise(r.lp))}${line('Swap volume', money(r.volume))}
    ${r.hook && r.hook !== native ? '<p>Hook enabled. The estimate covers the core swap fee only.</p>' : ''}
    <h3>Contracts</h3>${address(r.version === 4 ? 'Pool ID' : 'Pool', r.id, r.version === 4)}
    ${r.assets.map((a) => (a.address === native ? line('ETH', 'Native') : address(escape(a.symbol), a.address))).join('')}
    ${r.hook && r.hook !== native ? address('Hook', r.hook) : ''}
    <h3>${bin === undefined ? 'Swaps' : clock(end - width + 1) + '–' + clock(end) + ' UTC'}</h3>
    <div id="trades">Reading swaps…</div>`,
  )
  try {
    const trades = (await swaps(id, d.seconds, d.end)).filter(
      (s) => bin === undefined || (s.time > end - width && s.time <= end),
    )
    if (thisDetail !== detailId || !$('#trades')) return
    const list = $('#trades')
    let length = 0
    const more = () => {
      $('#more')?.remove()
      const batch = trades.slice(length, length + 40)
      list.insertAdjacentHTML(
        'beforeend',
        batch
          .map(
            (s) => `<div class="trade">
        <div>${link(explorer + '/tx/' + s.hash, clock(s.time))}<small>Log ${s.log} · ${escape(r.assets[s.input].symbol)} in</small></div>
        <div>${precise(s.lp)} LP<small>${percent(s.fee)} total · ${percent(s.protocol)} protocol</small></div></div>`,
          )
          .join(''),
      )
      length += batch.length
      if (length < trades.length) {
        list.insertAdjacentHTML('beforeend', '<button id="more" class="outlined">More swaps</button>')
        $('#more').onclick = more
      }
    }
    list.textContent = trades.length ? '' : 'No retained swaps'
    more()
  } catch {
    if (thisDetail === detailId && $('#trades'))
      $('#trades').textContent = 'Could not load swaps. Reopen this pool to retry.'
  }
}
const input = (label: string, key: string, value: number, step = 'any') =>
  `<label>${label}<input type="number" step="${step}" required min="0" max="1000000000" name="${key}" value="${value}"></label>`
function limits(depth: number, swaps: number, bps: number, only: boolean) {
  return (
    input('Minimum active depth ($)', 'depth', depth) +
    input('Minimum swaps', 'swaps', swaps, '1') +
    input('Minimum fee yield (bp)', 'bps', bps) +
    `<label class="checkbox"><input type="checkbox" name="new" ${only ? 'checked' : ''}>Created in the scanned blocks</label>`
  )
}
$('#filters').onclick = () => {
  open(
    'Pool filters',
    `<form>${limits(minDepth, minSwaps, minBps, newOnly)}
    <p>Set depth to zero to include pools without a dollar quote. Filters apply to both the chart and the table.</p>
    <div class="actions"><button type="submit" class="primary">Apply filters</button><button type="button" class="outlined" id="remove">Clear all</button></div></form>`,
  )
  const form = $<HTMLFormElement>('form')
  form.onsubmit = (e) => {
    e.preventDefault()
    const f = new FormData(form)
    minSwaps = Number(f.get('swaps'))
    minDepth = Number(f.get('depth'))
    minBps = Number(f.get('bps'))
    newOnly = f.has('new')
    dialog.close()
    reset()
  }
  $('#remove').onclick = () => {
    dialog.close()
    clear()
  }
}
$('#alerts').onclick = () => {
  const d = data
  if (!d) return
  const r = d.rule
  open(
    'Alerts',
    `<h3>Scanner rule</h3>
    ${line('Telegram', d.telegram ? 'Configured' : d.mode === 'replay' ? 'Off in snapshot' : 'Not configured')}
    ${line('Rolling window', r.window / 60 + ' min')}${line('Minimum fee yield', r.minBps + ' bp')}
    ${line('Minimum depth', money(r.minDepth))}${line('Minimum swaps', String(r.minSwaps))}
    ${line('New pools only', r.newOnly ? 'Yes' : 'No')}
    <p>One alert when a pool first meets all thresholds after startup. It must fall below a threshold before another alert can fire. Cooldown is 30 minutes per pool.</p>
    <h3>Recent crossings</h3>${d.hits.map((h) => line(escape(h.pair) + ' · v' + h.version, basis(h.bps) + ' bp · ' + clock(h.time))).join('') || '<p>' + (d.mode === 'replay' ? 'Run the live scanner to collect alerts.' : 'No crossings since startup.') + '</p>'}
    <h3>Configure Telegram</h3><p>Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in the server’s .env file. Copy the thresholds below into the same file and restart the scanner.</p>
    <form>${limits(r.minDepth, r.minSwaps, r.minBps, r.newOnly)}
    <pre id="settings"></pre><button type="button" class="outlined" id="copy-rule">${icon('copy')}Copy thresholds</button></form>`,
  )
  const form = $<HTMLFormElement>('form')
  const update = () => {
    const f = new FormData(form)
    const template = [
      'ALERT_BPS=' + f.get('bps'),
      'ALERT_SWAPS=' + f.get('swaps'),
      'ALERT_DEPTH=' + f.get('depth'),
      'ALERT_SECONDS=' + r.window,
      'ALERT_NEW_ONLY=' + f.has('new'),
    ].join('\n')
    $('#settings').textContent = template
    $('#copy-rule').dataset.copy = template
    $<HTMLButtonElement>('#copy-rule').disabled = !form.checkValidity()
  }
  form.querySelector<HTMLInputElement>('[name=swaps]')!.min = '1'
  form.oninput = update
  form.onsubmit = (e) => e.preventDefault()
  update()
}
function source() {
  const d = data
  if (!d) return
  open(
    'Robinhood Chain',
    `<p>Uniswap v3 and v4 · Mainnet · Chain ID 4663</p>
    ${line('Source', d.mode === 'replay' ? 'Recorded swaps' : 'JSON-RPC')}
    ${
      d.block
        ? line('Through', date(d.end) + ' · ' + clock(d.end) + ' UTC') +
          line('Latest block', link(explorer + '/block/' + d.block, integer(d.block))) +
          line('First batch block', integer(d.from)) +
          line('Excluded logs', integer(d.excluded)) +
          line('Unpriced swaps', integer(d.unpriced)) +
          line('ETH reference', money(d.eth))
        : ''
    }
    <p>Counts cover the full block batches overlapping the window, before filters. Exclusions include unrelated v3 forks, unresolved pool keys and swaps without usable active liquidity.</p>
    ${address('v3 factory', factory)}${address('v4 manager', manager)}
    <p>${link('https://docs.robinhood.com/chain/connecting/', 'Network documentation')}</p>`,
  )
}
function guide() {
  open(
    'Reading the scanner',
    `<h3>Fee yield</h3><p>Each swap contributes its estimated LP fee divided by the modeled active depth after that swap. The scanner adds these ratios over the window. One basis point (bp) is 0.01%.</p>
    <h3>Active depth</h3><p>Estimated capital around the current price, from P ÷ 1.01 to P × 1.01. The model holds post-swap liquidity constant across the band. Actual liquidity changes at ticks. The table shows the last observed depth.</p>
    <h3>LP fees</h3><p>Input value times the swap fee after the estimated protocol share. The rate shown in the table is the latest total swap fee. An asterisk marks dynamic fees. Protocol settings and the ETH quote are sampled at each batch end.</p>
    <p>Dollar estimates use USDG at $1 or ETH and WETH at the ETH/USDG pool price. Unpriced pools show a dash and contribute only to counts and fee yield.</p>
    <h3>Chart</h3><p>The line accumulates the selected metric across matching pools. Bars show individual intervals. Select a point to inspect the swaps behind it. All times are UTC.</p>
    <h3>Limits</h3><p>Fees exclude gas, liquidity changes between swaps, hook transfers and changes in token value. A high ratio may reflect a thin pool. Token symbols can be imitated. Verify contract addresses before relying on them.</p>
    <p>${link('https://developers.uniswap.org/docs/protocols/v4/deployments', 'Uniswap deployments')}</p>`,
  )
}
$('#metric-title').onclick = $('#guide').onclick = $('#explain').onclick = guide
$('#network').onclick = $('#status').onclick = source
$('#export').onclick = () => {
  if (!data) return
  const d = data
  const blob = new Blob(
    [
      csv([
        [
          'chain',
          'source',
          'start_utc',
          'end_utc',
          'last_block',
          'pool_id',
          'version',
          'token0',
          'address0',
          'token1',
          'address1',
          'latest_fee_pips',
          'volume_usd',
          'depth_usd',
          'swaps',
          'lp_fees_usd',
          'fee_yield_bp',
        ],
        ...visible.map((r) => [
          4663,
          d.mode,
          new Date(d.start * 1000).toISOString(),
          new Date(d.end * 1000).toISOString(),
          d.block,
          r.id,
          r.version,
          ...r.assets.flatMap((a) => [a.symbol, a.address]),
          r.lastFee,
          r.volume,
          r.depth,
          r.swaps,
          r.lp,
          r.bps,
        ]),
      ]),
    ],
    { type: 'text/csv;charset=utf-8' },
  )
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = 'fee-flow-' + d.block + '-' + d.seconds + 's.csv'
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
async function refresh() {
  const id = ++sequence
  try {
    const next = await pools(seconds)
    if (id !== sequence) return
    data = next
    render()
  } catch {
    if (id !== sequence) return
    $('#notice').hidden = false
    $('#notice').textContent = 'Scanner unavailable. Retrying in 8 seconds.'
    $('#status').textContent = 'Disconnected'
  }
}
new ResizeObserver(() => {
  if (data) draw(visible, data, metric, interval)
}).observe($('#chart'))
void refresh()
window.setInterval(() => {
  if (!document.hidden && !dialog.open && data?.mode !== 'replay') void refresh()
}, 8000)
