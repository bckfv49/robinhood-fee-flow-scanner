import {
  $,
  clock,
  date,
  decorate,
  download,
  icon,
  integer,
  line,
  link,
  money,
  pair,
  period,
  activeDuration,
} from './format.ts'
import { explorer, factory, manager, type Report, type Row } from '../src/model.ts'
import { pagesURL } from '../src/links.ts'
import { openReport } from './report.ts'
import { timeRange } from './market.ts'
import { draw } from './chart.ts'
import { pools } from './source.ts'
import { address, inspect } from './detail.ts'
import { compare } from './comparison.ts'
import { alertSettings } from './alerts.ts'
import { feeMap } from './map.ts'
import { screens, applyScreen, editFilters } from './filters.ts'
import { renderRows, updatePin } from './table.ts'
import {
  columns,
  keys,
  defaultView,
  select,
  filterCount,
  all,
  decodeView,
  encodeView,
  isPoolId,
  type Key,
} from './selection.ts'

decorate()
const dialog = $<HTMLDialogElement>('dialog')
const body = $('#body')
const query = $<HTMLInputElement>('#query')
const stateKey = 'fee-flow:screen:' + location.pathname
let params = new URLSearchParams(location.hash.slice(1))
let restore = true
let savedView = ''
if (!location.hash && location.protocol !== 'file:') {
  try {
    const nav = performance.getEntriesByType?.('navigation')?.[0] as
      PerformanceNavigationTiming | undefined
    if (!nav || nav.type === 'reload' || nav.type === 'back_forward')
      params = new URLSearchParams(sessionStorage.getItem(stateKey) ?? '')
  } catch {}
}
let paused = false
const initial = decodeView(params)
const tabs = { scanner: initial.view, pins: defaultView(true) }
let view = tabs.scanner
let watching = false,
  layout = Number(params.get('layout') === 'map')
let seconds: number = initial.seconds,
  metric = initial.metric
let data: Report | undefined,
  visible: Row[] = []
let sequence = 0,
  toastTimer: number,
  disconnected = false
const selected = new Set(params.getAll('compare').filter(isPoolId).slice(0, 3))
const pins = new Set<string>()
try {
  const saved = JSON.parse(localStorage.getItem('pools') ?? '[]')
  if (Array.isArray(saved))
    for (const id of saved) if (typeof id === 'string' && isPoolId(id)) pins.add(id)
} catch {}
query.value = view.query

function toast(text: string) {
  const node = $('#toast')
  const host = dialog.open ? dialog : document.body
  host.append(node)
  node.textContent = text
  node.hidden = false
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => (node.hidden = true), 2400)
}
async function copy(value: string, message = 'Copied') {
  try {
    await navigator.clipboard.writeText(value)
    toast(message)
  } catch {
    window.prompt('Copy this text', value)
  }
}
function share(options: { pool?: string; comparison?: boolean; axis?: number } = {}) {
  if (!data) return
  const p = encodeView(watching ? defaultView() : view, data.seconds, metric)
  if (layout && !watching) p.set('layout', 'map')
  if (options.pool) p.set('pool', options.pool)
  if (options.comparison) {
    for (const id of selected) p.append('compare', id)
    if (options.axis) p.set('axis', String(options.axis))
  }
  const base =
    location.protocol === 'file:' ? pagesURL + 'snapshot.html' : location.origin + location.pathname
  void copy(
    base + '#' + p,
    paused || data.opening ? 'Live link copied. Use Report for these exact values.' : 'Link copied',
  )
}
function open(title: string, html: string) {
  restore = false
  body.onclick = null
  dialog.classList.remove('wide')
  $('#dialog-title').textContent = title
  body.innerHTML = html
  if (!dialog.open) dialog.showModal()
  else $('#close').focus({ preventScroll: true })
  body.scrollTop = 0
}
$('#close').onclick = () => dialog.close()
dialog.onclick = (e) => {
  if (e.target !== dialog) return
  const b = dialog.getBoundingClientRect()
  if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom)
    dialog.close()
}
function choose(group: string, active: number) {
  for (const node of document.querySelectorAll<HTMLButtonElement>('[data-' + group + ']')) {
    const pressed = String(Number(node.dataset[group]) === active)
    if (node.getAttribute('aria-pressed') !== pressed) node.setAttribute('aria-pressed', pressed)
  }
}
function reset(reason: 'selection' | 'sort' = 'selection') {
  view.page = 0
  render(reason)
}
function clear() {
  Object.assign(view, defaultView(watching), { filters: { ...all } })
  query.value = ''
  reset()
}
function switchTab(saved: boolean) {
  if (watching === saved) return
  watching = saved
  view = watching ? tabs.pins : tabs.scanner
  query.value = view.query
  navigation()
  render()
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
  updatePin(id, pins.has(id))
  $('#pin-count').textContent = pins.size ? String(pins.size) : ''
  if (watching) render()
  return pins.has(id)
}
function header(d: Report) {
  const allWindow = $('[data-window="3600"]')
  const shortRecording = d.mode === 'replay' && !d.opening && d.availableSeconds <= 3600
  const connection = $('#connection')
  connection.hidden = !d.opening
  connection.textContent = d.opening
    ? { connecting: 'Connecting…', offline: 'Offline', retrying: 'Retrying…' }[d.opening]
    : ''
  const full = shortRecording && d.seconds === 3600
  allWindow.textContent = shortRecording ? 'All' : '1h'
  allWindow.title = shortRecording ? 'Full recording' : 'One hour'
  const pause = $('#pause')
  pause.title = paused ? 'Show the latest completed block' : 'Hold these values while scanning continues'
  pause.hidden = d.mode === 'replay' || !d.end
  pause.innerHTML = icon(paused ? 'play' : 'pause') + (paused ? 'Resume' : 'Pause')
  pause.setAttribute('aria-label', paused ? 'Resume live updates' : 'Pause live updates')
  pause.setAttribute('aria-pressed', String(paused))
  const label = paused
    ? 'Paused'
    : disconnected
      ? 'Disconnected'
      : { replay: 'Snapshot', live: 'Live', syncing: 'Syncing', stale: 'RPC interrupted' }[d.mode]
  $('#status').innerHTML =
    `<span class="mode ${paused ? 'paused' : disconnected ? 'stale' : d.mode}">${!paused && !disconnected && d.mode === 'live' ? '<i></i>' : icon('clock')}${label}</span>` +
    (d.end
      ? `<span class="dot">·</span>${d.mode === 'replay' ? date(d.end) + ' ' : ''}${clock(d.end)} UTC<span class="block">Block ${integer(d.block)}</span>`
      : '')
  const partial = d.mode === 'live' && activeDuration(d) < d.seconds
  if (d.opening) {
    const duration = document.createElement('span')
    duration.className = 'duration'
    duration.textContent = '· ' + period(activeDuration(d))
    duration.title = 'Time covered by this snapshot'
    $('#status').append(duration)
  }
  if (partial) {
    const fill = document.createElement('span')
    fill.className = 'history-fill'
    fill.title = d.webRpc ? 'Loading earlier swaps in the background' : 'Time covered by indexed swaps'
    fill.innerHTML =
      '<i style="--percent:' +
      Math.round((activeDuration(d) / d.seconds) * 100) +
      '%"></i>' +
      period(activeDuration(d)) +
      ' / ' +
      period(d.seconds)
    $('#status').append(fill)
  }
  const note = $('#notice')
  note.textContent = disconnected
    ? 'Scanner unavailable. Retrying in 8 seconds.'
    : d.mode === 'stale'
      ? 'RPC unavailable. Showing the last indexed block while the scanner retries.'
      : !d.end
        ? 'Checking Uniswap pool contracts and indexing recent blocks…'
        : activeDuration(d) < d.seconds && !full
          ? 'Partial window · ' +
            integer(activeDuration(d)) +
            ' of ' +
            integer(d.seconds) +
            ' seconds indexed'
          : full
            ? 'Full recording · ' + clock(d.start) + '–' + clock(d.end) + ' UTC'
            : ''
  if (d.webRpc) {
    if (d.mode === 'stale') {
      note.textContent = navigator.onLine
        ? d.end
          ? 'Connection interrupted. Showing the last indexed block. Retrying automatically.'
          : 'Public RPC unavailable. Retrying automatically.'
        : 'Offline. Updates resume when you reconnect.'
    } else if (!d.end) {
      note.textContent = 'Connecting to Robinhood Chain and checking recent swaps…'
    } else if (d.mode === 'syncing') {
      note.textContent = 'Catching up with the current block. Figures reflect the time shown above.'
    }
    if (d.mode !== 'live') {
      const snapshot = document.createElement('a')
      snapshot.className = 'link'
      snapshot.href = './snapshot.html'
      snapshot.textContent = 'Explore a recording'
      note.append(' ', snapshot)
    }
  } else if (d.mode === 'replay' && location.pathname.endsWith('/snapshot.html')) {
    const live = document.createElement('a')
    live.className = 'link'
    live.href = './'
    live.textContent = 'Open live scanner'
    note.append(full ? ' · ' : 'Recorded mainnet swaps · ', live)
  }
  if ((partial || d.opening) && !disconnected) note.textContent = ''
  if (paused) note.textContent = 'Block ' + integer(d.block) + ' · Scanning continues while paused.'
  note.hidden = !note.textContent
  choose('window', d.seconds)
}
function navigation() {
  $('#title').textContent = watching ? 'Watchlist' : 'Pool scanner'
  $('#pin-count').textContent = pins.size ? String(pins.size) : ''
  $('#pins').setAttribute('aria-pressed', String(watching))
  $('#scanner').setAttribute('aria-pressed', String(!watching))
}
let lastContext = ''
function controls(d: Report) {
  choose('version', view.version)
  choose('layout', layout)
  screens(view, d, metric)
  $('#share').hidden = watching
  const applied = filterCount(view.filters)
  $('#applied').textContent = String(applied || '')
  $('#count').textContent = integer(visible.length)
  $<HTMLButtonElement>('#report').disabled = !visible.length
  $('#reset-view').hidden = !view.version && !view.query && !applied
  $('#reset-view').textContent = view.query ? 'Clear search' : view.version ? 'All versions' : 'Show all'
  $<HTMLButtonElement>('#export').disabled = !visible.length
  const inactive: string[] = []
  if (watching && pins.size) {
    const active = new Set<string>(d.rows.map((r) => r.id))
    for (const id of pins) if (!active.has(id)) inactive.push(id)
  }
  const context = $('#context')
  const prior = visible.some((r) => r.previousBps !== null)
  const markup =
    (watching && inactive.length
      ? `<button id="inactive">${inactive.length} inactive · Manage</button> · `
      : '') +
    (layout
      ? '<span class="context-long">Select a tile to inspect its swaps</span>'
      : `<button id="explain-yield"><span class="context-long">${prior ? 'Change vs. prior ' + period(d.seconds) + ' · ' : ''}Top tx = largest share of yield</span><span class="context-short">Top tx</span>${icon('info')}</button>`)
  if (markup !== lastContext) {
    lastContext = markup
    context.innerHTML = markup
    if ($('#explain-yield')) $('#explain-yield').onclick = guide
  }
  if ($('#inactive'))
    $('#inactive').onclick = () =>
      open(
        'Inactive pools',
        '<p>These saved pools have no swaps in this window. Remove a pool or switch to a longer window.</p>' +
          inactive
            .map(
              (id) =>
                `<div class="line"><button data-copy="${id}">${id.slice(0, 10)}…${id.slice(-6)} ${icon('copy')}</button><button data-unpin="${id}">Remove</button></div>`,
            )
            .join(''),
      )
  const sorter = $<HTMLSelectElement>('#order')
  sorter.hidden = !!layout
  if (!sorter.length)
    for (const k of keys)
      for (const sign of ['↓', '↑']) sorter.add(new Option(columns[k] + ' ' + sign, k + sign))
  sorter.value = view.order + (view.desc ? '↓' : '↑')
}

function saveView(d: Report) {
  if (!watching && location.protocol !== 'file:') {
    const p = encodeView(view, d.seconds, metric)
    if (layout) p.set('layout', 'map')
    if (savedView !== String(p)) {
      savedView = String(p)
      try {
        sessionStorage.setItem(stateKey, savedView)
      } catch {}
    }
  }
}
function render(reason: 'data' | 'selection' | 'sort' | 'layout' = 'selection') {
  if (!data) return
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const target = active?.closest('.table-box') ? active.dataset : undefined
  // Page and metric changes bypass selection. Sorting changes display order only.
  const previous = visible
  if (reason !== 'layout') visible = select(data, view, watching ? pins : undefined)
  if (reason === 'data') {
    header(data)
    choose('metric', metric)
    navigation()
  }
  saveView(data)
  controls(data)
  const changed = previous.length !== visible.length || previous.some((row, i) => row !== visible[i])
  if (reason === 'data' || (reason === 'selection' && changed))
    draw(visible, data, metric, interval, chartSize)
  const map = $('#map')
  map.hidden = !layout || !visible.length
  $('table').hidden = !!layout || !visible.length
  $('#pagination').hidden = !!layout
  if (!map.hidden) {
    if (reason !== 'selection' || changed) feeMap(map, visible)
  } else if (!layout) renderRows(visible, view, pins, data)
  $('#empty').hidden = !!visible.length
  if (!visible.length)
    $('#empty').innerHTML = !data.end
      ? 'Waiting for completed blocks'
      : watching && !pins.size
        ? 'Use the star beside a pool to save it here'
        : (watching ? 'No saved pools traded in this selection' : 'No pools match this selection') +
          '<button id="clear">Clear filters</button>'
  if (target && document.activeElement !== active)
    for (const key of ['pin', 'id', 'sort', 'page']) {
      if (target[key])
        document
          .querySelector<HTMLButtonElement>(
            (layout ? '#map ' : key === 'page' ? '#pagination ' : 'table ') +
              '[data-' +
              key +
              '="' +
              CSS.escape(target[key]) +
              '"]',
          )
          ?.focus({ preventScroll: true })
    }
}
function interval(index: number) {
  const d = data!
  const { start, end } = timeRange(d, index)
  const entries = visible
    .map((r) => ({ r, bin: r.series.find((b) => b[0] === index) }))
    .filter((x) => x.bin && (metric === 2 || x.r.lp !== null))
    .sort((a, b) => b.bin![metric + 1]! - a.bin![metric + 1]!)
  open(
    'Interval activity',
    `<p>${date(end)} · ${clock(start)}–${clock(end)} UTC</p>
    <p>Open a pool to inspect its swaps in this interval.</p>` +
      (entries
        .map(
          ({ r, bin }) => `<button class="result" data-id="${r.id}" data-bin="${index}">${pair(r)}
      <span>${metric === 2 ? integer(bin![3]) + ' swaps' : money(bin![metric + 1]!)}</span>${icon('right')}</button>`,
        )
        .join('') || '<p>No matching swaps</p>'),
  )
}
function comparison(axis: 1 | 2 | 3 | 4 = 4) {
  const d = data
  if (!d) return
  if (!selected.size) for (const row of visible.slice(0, 2)) selected.add(row.id)
  open('Compare pools', '')
  dialog.classList.add('wide')
  compare(
    body,
    d,
    selected,
    () =>
      share({
        comparison: true,
        axis: Number($('#compare-metrics [aria-pressed=true]')?.dataset.axis ?? 4),
      }),
    toast,
    axis,
  )
}
function detail(id: string, bin?: number, fromCompare?: 1 | 2 | 3 | 4) {
  const d = data
  const r = d?.rows.find((row) => row.id === id)
  if (!d || !r) {
    toast('Pool has no swaps in this window')
    return
  }
  void inspect(open, d, r, bin, {
    saved: pins.has(id),
    save: () => pin(id),
    share: () => share({ pool: id }),
    back:
      bin !== undefined ? () => interval(bin) : fromCompare ? () => comparison(fromCompare) : undefined,
    compare: () => {
      if (selected.size >= 3 && !selected.has(id)) {
        toast('Remove a pool from Compare first')
        return
      }
      selected.add(id)
      comparison()
    },
  })
}
// Once the visitor starts working, a delayed live report must not reopen a shared link.
query.onfocus = () => {
  restore = false
}
query.oninput = () => {
  restore = false
  view.query = query.value
  reset()
}
$<HTMLSelectElement>('#order').onchange = () => {
  restore = false
  const text = $<HTMLSelectElement>('#order').value
  view.order = text.slice(0, -1) as Key
  view.desc = text.endsWith('↓')
  reset('sort')
}
$<HTMLSelectElement>('#screens').onchange = () => {
  restore = false
  const preset = applyScreen($<HTMLSelectElement>('#screens').value)
  if (!preset) return
  if ('filters' in preset) {
    view.filters = preset.filters
    reset()
    return
  }
  Object.assign(view, preset.view)
  query.value = view.query
  metric = preset.metric
  seconds = preset.seconds
  if (seconds === data?.seconds) {
    sequence++
    render('data')
  } else {
    paused = false
    void refresh()
  }
}
$('#share').onclick = () => share()
$('#pause').onclick = () => {
  if (!data || data.mode === 'replay') return
  paused = !paused
  sequence++
  if (paused) header(data)
  else {
    header(data)
    void refresh()
  }
}
$('#report').onclick = () => {
  if (data && visible.length) {
    openReport(open, dialog, visible, data, view, metric, watching)
  }
}
$('#reset-view').onclick = () => {
  if (view.query) {
    query.value = view.query = ''
    reset()
  } else if (view.version) {
    view.version = 0
    reset()
  } else {
    view.filters = { ...all }
    reset()
  }
}
$('#compare').onclick = () => comparison()
$('#filters').onclick = () => {
  if (data)
    editFilters(
      open,
      view,
      data,
      metric,
      watching ? pins : undefined,
      (filters) => {
        view.filters = filters
        dialog.close()
        reset()
      },
      toast,
    )
}
$('#alerts').onclick = () => {
  if (data) alertSettings(data, open)
}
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
    if (row) detail(row.dataset.row!)
    return
  }
  restore = false
  const d = btn.dataset
  if (d.window) {
    if (Number(d.window) === data?.seconds && seconds === data.seconds) return
    paused = false
    seconds = Number(d.window)
    // Commit the active button and its values in the same render, even
    // when the self-hosted API returns a different window asynchronously.
    view.page = 0
    void refresh(true)
  }
  if (d.version && Number(d.version) !== view.version) {
    view.version = Number(d.version)
    reset()
  }
  if (d.metric && Number(d.metric) !== metric) {
    metric = Number(d.metric)
    choose('metric', metric)
    if (data) {
      saveView(data)
      screens(view, data, metric)
      draw(visible, data, metric, interval, chartSize)
    }
  }
  if (d.layout && Number(d.layout) !== layout) {
    layout = Number(d.layout)
    render('layout')
  }
  if (d.page && data) {
    view.page += Number(d.page)
    renderRows(visible, view, pins, data)
    $('.table-tools').scrollIntoView()
  }
  if (d.sort) {
    view.desc = view.order === d.sort ? !view.desc : true
    view.order = d.sort as Key
    reset('sort')
  }
  if (d.pin) pin(d.pin)
  if (d.unpin) {
    pin(d.unpin)
    btn.closest('.line')?.remove()
    if (!body.querySelector('.line')) dialog.close()
  }
  if (d.comparePool) detail(d.comparePool, undefined, Number(d.axisValue) as 1 | 2 | 3 | 4)
  if (d.id) detail(d.id, d.bin ? Number(d.bin) : undefined)
  if (d.copy) void copy(d.copy)
  if (btn.id === 'clear') clear()
})
function source() {
  const d = data
  if (!d) return
  open(
    'Robinhood Chain',
    `<p>Uniswap v3 and v4 · Mainnet · Chain ID 4663</p>
    ${d.opening ? '<p>This snapshot covers ' + period(activeDuration(d)) + ' of recorded swaps. The scanner switches to live blocks when the public RPC responds. Close this panel to see the latest update.</p>' : ''}
    ${line('Source', d.mode === 'replay' ? 'Recorded swaps' : d.webRpc ? 'Public RPC · ' + d.webRpc : 'JSON-RPC')}
    ${d.webRpc ? '<p>This tab reads verified pool contracts and recent swaps directly from public RPC endpoints. It checks for new data about every 12 seconds, 32 blocks behind the chain tip. Updates pause in background tabs. Recent public blocks can be reused after a reload or in another tab. The scanner checks the saved block hash and timestamp first. If saved blocks are unavailable it starts with a short history.</p><p><a class="link" href="./snapshot.html">Explore a recording</a></p>' : ''}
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
    <p>Unpriced swaps cover the selected window before filters. Excluded logs cover overlapping block batches. Exclusions include unrelated v3 forks, unresolved pool keys and swaps without usable active liquidity.</p>
    ${address('v3 factory', factory)}${address('v4 manager', manager)}
    <p>${link('https://docs.robinhood.com/chain/connecting/', 'Network documentation')}</p>`,
  )
}
function guide() {
  open(
    'Reading the scanner',
    `<h3>Fee yield</h3><p>Each swap contributes its estimated LP fee divided by the modeled active depth after that swap. The scanner adds these ratios over the window. One basis point (bp) is 0.01%.</p>
    <h3>Top transaction</h3><p>Top tx is the largest share of a pool’s fee yield attributable to one transaction. Multiple swaps in that transaction count together. A high share means a single trade or route drove much of the yield.</p>
    <p>Change is the difference in basis points from the previous window of equal length. It appears only with complete history for both windows.</p>
    <h3>Pool screens</h3><p>Active pools requires $1,000 in depth and three swaps. Broad activity requires $1,000 in depth and eight transactions, with no transaction accounting for more than 40% of yield. New pools shows pools first initialized in the indexed block batches that overlap this window.</p>
    <h3>Active depth</h3><p>Estimated capital around the current price, from P ÷ 1.01 to P × 1.01. The model holds post-swap liquidity constant across the band. Actual liquidity changes at ticks. The table shows the last observed depth.</p>
    <h3>LP fees</h3><p>Input value times the swap fee after the estimated protocol share. The rate shown in the table is the latest total swap fee. An asterisk marks dynamic fees. Protocol settings and the ETH quote are sampled at each batch end.</p>
    <p>Dollar estimates use USDG at $1 or ETH and WETH at the ETH/USDG pool price. Unpriced pools show a dash and contribute only to counts and fee yield.</p>
    <h3>Share or save</h3><p>Share opens the chosen filters on the latest data. Report captures the rows at the block on screen. Save the report as HTML for offline reading, or use Print / PDF. CSV includes the raw values for all matching pools.</p>
    <h3>Chart</h3><p>The line accumulates the selected metric across matching pools. Bars show individual intervals. Select a point to inspect the swaps behind it. All times are UTC. The activity bars beside each pool show fee yield by interval, scaled to its own peak. On the map, tile area represents estimated LP fees and color indicates top transaction share.</p>
    <h3>Limits</h3><p>Fees exclude gas, liquidity changes between swaps, hook transfers and changes in token value. A high ratio may reflect a thin pool. Token symbols can be imitated. Verify contract addresses before relying on them.</p>
    <p>${link('https://developers.uniswap.org/docs/protocols/v4/deployments', 'Uniswap deployments')}</p>`,
  )
}
$('#metric-title').onclick = $('#guide').onclick = $('#explain').onclick = guide
$('#network').onclick = $('#status').onclick = source

$('#export').onclick = () => {
  const d = data
  if (!d) return
  download(
    [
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
        'transactions',
        'largest_tx',
        'top_tx_percent',
        'without_top_tx_bp',
        'previous_yield_bp',
        'last_block_hash',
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
        r.transactions,
        r.largestTx,
        r.concentration,
        Math.max(0, r.bps - r.largestBps),
        r.previousBps,
        d.blockHash,
      ]),
    ],
    'fee-flow-' + d.block + '-' + d.seconds + 's.csv',
  )
}
window.addEventListener('hashchange', () => {
  paused = false
  params = new URLSearchParams(location.hash.slice(1))
  const next = decodeView(params)
  seconds = next.seconds
  metric = next.metric
  layout = Number(params.get('layout') === 'map')
  watching = false
  tabs.scanner = next.view
  view = next.view
  query.value = view.query
  selected.clear()
  for (const id of params.getAll('compare').filter(isPoolId).slice(0, 3)) selected.add(id)
  if (dialog.open) dialog.close()
  restore = true
  void refresh()
})
async function refresh(windowChanged = false) {
  if (paused) return
  const id = ++sequence
  let next: Report
  try {
    next = await pools(seconds)
  } catch {
    if (id !== sequence) return
    disconnected = true
    if (data) header(data)
    else {
      $('#notice').hidden = false
      $('#notice').textContent = 'Scanner unavailable. Retrying in 8 seconds.'
      $('#status').textContent = 'Disconnected'
    }
    return
  }
  if (id !== sequence || (dialog.open && data) || paused) return
  if (
    !restore &&
    !windowChanged &&
    data &&
    data.rows === next.rows &&
    data.blockHash === next.blockHash &&
    data.seconds === next.seconds
  ) {
    // A connectivity change updates status without rebuilding the same market.
    const changed =
      disconnected ||
      data.mode !== next.mode ||
      data.webRpc !== next.webRpc ||
      data.opening !== next.opening
    disconnected = false
    data = next
    if (changed) header(next)
    return
  }
  disconnected = false
  data = next
  render('data')
  if (restore && data.end && (!data.opening || data.opening === 'offline')) {
    restore = false
    const pool = params.get('pool')
    if (pool && isPoolId(pool)) detail(pool)
    else if (selected.size)
      comparison(([1, 2, 3, 4] as const).find((v) => v === Number(params.get('axis'))) ?? 4)
  }
}
// Reuse the measured chart bounds so typing and window changes do not
// force an intermediate layout between the controls and the table.
let chartSize: DOMRectReadOnly | undefined
new ResizeObserver(([entry]) => {
  if (!entry) return
  chartSize = entry.contentRect
  if (!data) return
  const svg = $('#chart > svg')
  const { width, height } = chartSize
  if (
    svg &&
    (Math.round(width) !== Number(svg.getAttribute('width')) ||
      Math.round(height) !== Number(svg.getAttribute('height')))
  ) {
    draw(visible, data, metric, interval, chartSize)
  }
  if (!$('#map').hidden) feeMap($('#map'), visible)
}).observe($('#chart'))
dialog.addEventListener('close', () => {
  if (seconds !== data?.seconds || data?.mode !== 'replay' || data.opening) void refresh()
})
window.addEventListener('feedchange', () => {
  if (!document.hidden && !dialog.open) void refresh()
})
void refresh()
window.setInterval(() => {
  if (document.hidden || dialog.open) return
  if (data?.webRpc) {
    if (data.mode === 'live' && Date.now() / 1000 - data.end > 45) void refresh()
    return
  }
  if (data?.mode !== 'replay' || disconnected) void refresh()
}, 8000)
