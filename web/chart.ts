import type { Report, Row } from '../src/model.ts'
import { bucketCount } from '../src/model.ts'
import { $, clock, integer, money, icon, line, shareText } from './format.ts'

import { aggregate, labels, timeRange } from './market.ts'
const format = (v: number, m: number) => (m === 2 ? integer(v) : money(v))
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 })

function setText(node: Element, value: string) {
  if (node.textContent !== value) node.textContent = value
}

export function draw(
  rows: Row[],
  report: Report,
  metric: number,
  inspect: (index: number) => void,
  size?: DOMRectReadOnly,
) {
  const node = $('#chart'),
    tip = $('#tooltip')
  const w = Math.max(200, size ? Math.round(size.width) : node.clientWidth),
    h = size ? Math.round(size.height) : node.clientHeight
  const { bins, totals, priced, quoted, split, total, peak, peakIndex } = aggregate(rows, metric)
  const display = (value: number, m: number, v?: number) =>
    m === 2 || (v === undefined ? priced : quoted.has(v)) ? format(value, m) : '—'
  const coverage = $('#coverage')
  coverage.hidden = priced === rows.length
  if (!coverage.hidden)
    coverage.textContent =
      'Dollar totals cover ' +
      priced +
      ' of ' +
      rows.length +
      ' pools. Swap counts include all matching pools.'
  const peakLink = $('#peak')
  peakLink.hidden = !peak
  if (peak) {
    const range = timeRange(report, peakIndex)
    const span = range.end - range.start + 1
    const peakTime = clock(range.end)
    if (!peakLink.firstElementChild)
      peakLink.innerHTML = '<span></span><strong></strong><span></span>' + icon('arrow')
    setText(peakLink.children[0]!, 'Peak ' + span + 's')
    setText(peakLink.children[1]!, format(peak, metric) + (metric === 2 ? ' swaps' : ''))
    setText(peakLink.children[2]!, 'at ' + peakTime)
    peakLink.title = 'Open swaps for the highest interval ending at ' + peakTime + ' UTC'
    peakLink.onclick = () => inspect(peakIndex)
  }
  const title = $('#metric-title')
  if (title.dataset.label !== String(metric)) {
    title.dataset.label = String(metric)
    title.innerHTML = labels[metric] + ' ' + icon('info')
  }
  const amount = rows.length ? display(total, metric) : '—'
  setText($('#amount'), amount)
  $('#amount').toggleAttribute('data-wide', amount.length > 11)
  const ticks = 44
  const breakdown = $('#breakdown')
  if (!breakdown.firstElementChild) {
    const segment = (v: number) =>
      `<div class="split-row"><div><i class="swatch v${v}"></i>Uniswap v${v}</div><b></b><span></span></div>`
    breakdown.innerHTML = `<h2>Protocol split</h2>
      <div class="ticks" aria-hidden="true">${'<i></i>'.repeat(ticks)}</div>
      ${segment(3)}${segment(4)}<div class="divider"></div>
      ${line('', '')}${line('', '')}${line('Active pools', '')}`
  }
  const boundary = total ? Math.round((split[0] / total) * ticks) : -1
  const meter = $('#breakdown .ticks')
  if (meter.dataset.boundary !== String(boundary)) {
    meter.dataset.boundary = String(boundary)
    for (let i = 0; i < ticks; i++) {
      const segment = meter.children[i]!
      const name = total ? (i < boundary ? 'v3' : 'v4') : ''
      if (segment.className !== name) segment.className = name
    }
  }
  breakdown.querySelectorAll('.split-row').forEach((el, i) => {
    setText(el.querySelector('b')!, display(split[i]!, metric, i + 3))
    setText(
      el.lastElementChild!,
      total && (metric === 2 || quoted.has(i + 3)) ? shareText((100 * split[i]!) / total) : '—',
    )
  })
  const lines = breakdown.querySelectorAll('.line')
  let j = 0
  labels.forEach((label, i) => {
    if (i === metric) return
    const row = lines[j++]!
    setText(row.firstElementChild!, label)
    setText(row.lastElementChild!, display(totals[i]!, i))
  })
  setText(lines[2]!.lastElementChild!, integer(rows.length))
  const step = report.bucketSeconds
  const start = report.end - step * bucketCount
  const first = Math.max(0, Math.min(bucketCount - 1, Math.floor((report.start - start - 1) / step)))
  const n = bucketCount - first
  const right = w - 8,
    left = w < 480 ? 44 : 60,
    top = 12,
    bottom = h - 64,
    barBase = h - 28
  const gap = (right - left) / n
  const x = (i: number) => left + i * gap
  const high = total || 1
  const y = (v: number) => bottom - (v / high) * (bottom - top)
  const values = bins.slice(first)
  const cumulative = values.reduce<number[]>((acc, v) => {
    acc.push((acc.at(-1) ?? 0) + v)
    return acc
  }, [])
  const points = cumulative.map((v, i) => 'L' + x(i + 1) + ' ' + y(v)).join(' ')
  const path = 'M' + left + ' ' + bottom + ' ' + points
  const ticksY = h < 160 ? 2 : 4
  const divisions = metric === 2 ? Math.min(high, ticksY) : ticksY
  const grid = Array.from({ length: divisions + 1 }, (_, i) => {
    const value = metric === 2 ? Math.round(high * (1 - i / divisions)) : high * (1 - i / divisions)
    const label = (metric === 2 ? '' : '$') + compact.format(value)
    return `<path d="M${left} ${y(value)}H${right}" class="grid"/>
      <text x="0" y="${y(value) + 4}">${label}</text>`
  }).join('')
  const count = Math.min(n, w < 340 ? 2 : w < 500 ? 3 : w < 600 ? 4 : 6)
  const times = Array.from({ length: count + 1 }, (_, i) => {
    const j = i / count
    const t = Math.max(report.start, Math.round(start + step * (first + j * n)))
    // The left edge and the first bucket can fall in the same second.
    if (i > 0 && t === report.start) return ''
    return `<text x="${x(j * n)}" y="${h - 4}" text-anchor="${i === 0 ? 'start' : i === count ? 'end' : 'middle'}">${clock(t)}</text>`
  }).join('')
  // Group the bars by color so even a full window only needs two SVG paths.
  const strokes = ['', '']
  for (let i = 0; i < n; i++) {
    const v = values[i]!
    if (!v) continue
    const group = i + first === peakIndex ? 1 : 0
    const height = Math.max(1.5, (30 * v) / peak)
    strokes[group] += 'M' + x(i + 0.5).toFixed(2) + ' ' + barBase + 'v-' + height.toFixed(2)
  }
  const bars = `<g stroke-width="${gap * 0.76}" stroke="currentColor"><path class="bar" d="${strokes[0]}"/><path class="bar highest" d="${strokes[1]}"/></g>`
  node.setAttribute('aria-valuemin', String(first + 1))
  node.setAttribute('aria-valuenow', '60')
  node.removeAttribute('aria-valuetext')
  node.setAttribute('aria-disabled', String(!total))
  node.setAttribute(
    'aria-label',
    'Cumulative ' + labels[metric] + '. Arrow keys inspect intervals. Enter opens swaps.',
  )
  tip.hidden = true
  node.innerHTML = !report.end
    ? '<span class="blank">Waiting for the first block</span>'
    : !rows.length
      ? '<span class="blank">No pools match this selection</span>'
      : !total
        ? '<span class="blank">' +
          (metric === 2
            ? 'No swaps'
            : priced
              ? 'No ' + labels[metric]!.toLowerCase()
              : 'No dollar quotes. Select Swaps to see activity.') +
          '</span>'
        : `<svg width="${w}" height="${h}" aria-hidden="true">
      <defs><linearGradient id="tint" x1="0" x2="0" y1="0" y2="1"><stop stop-color="currentColor" stop-opacity=".24"/><stop offset="1" stop-color="currentColor" stop-opacity=".015"/></linearGradient>
      <pattern id="rule" width="4" height="4" patternUnits="userSpaceOnUse"><path d="M.5 0V4" stroke="currentColor" opacity=".08"/></pattern></defs>
      ${grid}${times}
      <path d="${path}V${bottom}H${left}Z" fill="url(#tint)"/>
      <path d="${path}V${bottom}H${left}Z" fill="url(#rule)"/>
      <path d="${path}" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round"/>
      <circle cx="${right}" cy="${top}" r="4" fill="currentColor"/>
      ${bars}
      <circle cx="${x(peakIndex - first + 1)}" cy="${y(cumulative[peakIndex - first]!)}" r="4" stroke="var(--accent)" fill="var(--panel)" stroke-width="2"/>
      <g id="cursor" visibility="hidden"><path d="M0 0V${barBase}" stroke="currentColor" stroke-dasharray="3 3"/><circle fill="currentColor" stroke="#18191a" stroke-width="2" r="5"/></g>
    </svg>`
  let index = n - 1,
    origin = 0,
    maxWidth = 0
  const show = (i: number) => {
    const cursor = $('#cursor')
    if (!cursor) return
    const next = Math.max(0, Math.min(n - 1, i))
    if (!tip.hidden && next === index) return
    index = next
    const pos = x(index + 1),
      value = cumulative[index]!
    const label = clock(start + (first + index + 1) * step) + ' UTC'
    const amount = format(value, metric)
    // Read geometry before updating SVG or text, and only on entry.
    if (tip.hidden) {
      origin = node.offsetLeft
      maxWidth = parseFloat(getComputedStyle(tip).width)
      tip.style.top = node.offsetTop + 8 + 'px'
      if (!tip.firstElementChild)
        tip.innerHTML =
          '<b></b>' +
          line('Cumulative', '') +
          line('Interval', '') +
          '<small>Open interval ' +
          icon('upRight') +
          '</small>'
    }
    node.setAttribute('aria-valuenow', String(index + first + 1))
    node.setAttribute('aria-valuetext', label + ', ' + amount)
    cursor.setAttribute('transform', 'translate(' + pos + ' 0)')
    cursor.setAttribute('visibility', 'visible')
    cursor.querySelector('circle')!.setAttribute('cy', String(y(value)))
    setText(tip.firstElementChild!, label)
    const fields = tip.querySelectorAll('strong')
    setText(fields[0]!, amount)
    setText(fields[1]!, format(values[index]!, metric))
    tip.style.left =
      origin +
      Math.max(4, Math.min(w - maxWidth, pos > w * 0.58 ? pos - maxWidth - 12 : pos + 12)) +
      'px'
    tip.hidden = false
  }
  const hide = () => {
    tip.hidden = true
    $('#cursor')?.setAttribute('visibility', 'hidden')
  }
  const pointer = (e: PointerEvent | MouseEvent) =>
    Math.floor((e.clientX - node.getBoundingClientRect().left - left) / gap)
  node.onpointermove = (e) => show(pointer(e))
  node.onpointerleave = hide
  node.onblur = hide
  node.onfocus = () => show(index)
  node.onclick = (e) => {
    if (total) {
      inspect(first + Math.max(0, Math.min(n - 1, pointer(e))))
      hide()
    }
  }
  node.onkeydown = (e) => {
    if (!total) return
    if (e.key === 'Enter') {
      inspect(index + first)
      hide()
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') show(index + 1)
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') show(index - 1)
    else if (e.key === 'Escape') hide()
    else if (e.key === 'Home') show(0)
    else if (e.key === 'End') show(n - 1)
    else return
    e.preventDefault()
  }
}
