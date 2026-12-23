import type { Report, Row } from '../src/model.ts'
import { bucketCount } from '../src/model.ts'
import { $, clock, integer, money, icon, line, shareText } from './format.ts'

import { aggregate, labels, timeRange } from './market.ts'
const format = (v: number, m: number) => (m === 2 ? integer(v) : money(v))
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 })

export function draw(rows: Row[], report: Report, metric: number, inspect: (index: number) => void) {
  const node = $('#chart'),
    tip = $('#tooltip')
  const { bins, totals, priced, quoted, split, total, peak, peakIndex } = aggregate(rows, metric)
  const display = (value: number, m: number, v?: number) =>
    m === 2 || (v === undefined ? priced : quoted.has(v)) ? format(value, m) : '—'
  const coverage = $('#coverage')
  coverage.hidden = priced === rows.length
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
    peakLink.innerHTML =
      '<span>Peak ' +
      span +
      's</span><strong>' +
      format(peak, metric) +
      (metric === 2 ? ' swaps' : '') +
      '</strong><span>at ' +
      peakTime +
      '</span>' +
      icon('arrow')
    peakLink.title = 'Open swaps for the highest interval ending at ' + peakTime + ' UTC'
    peakLink.onclick = () => inspect(peakIndex)
  }
  const share = total ? split[0]! / total : 0
  $('#metric-title').innerHTML = labels[metric] + ' ' + icon('info')
  $('#amount').textContent = rows.length ? display(total, metric) : '—'
  $('#amount').toggleAttribute('data-wide', ($('#amount').textContent?.length ?? 0) > 11)
  const ticks = 44
  const segment = (i: number) =>
    `<div class="split-row"><div><i class="swatch v${i + 3}"></i>Uniswap v${i + 3}</div><b>${display(split[i]!, metric, i + 3)}</b><span>${total && (metric === 2 || quoted.has(i + 3)) ? shareText((100 * split[i]!) / total) : '—'}</span></div>`
  $('#breakdown').innerHTML = `<h2>Protocol split</h2>
    <div class="ticks" aria-hidden="true">${Array.from({ length: ticks }, (_, i) => '<i class="' + (total ? (i < Math.round(share * ticks) ? 'v3' : 'v4') : '') + '"></i>').join('')}</div>
    ${segment(0)}${segment(1)}<div class="divider"></div>
    ${labels.map((label, i) => (i === metric ? '' : line(label!, display(totals[i]!, i)))).join('')}
    ${line('Active pools', integer(rows.length))}`

  const w = Math.max(200, node.clientWidth),
    h = node.clientHeight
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
    return `<text x="${x(j * n)}" y="${h - 4}" text-anchor="${i === 0 ? 'start' : i === count ? 'end' : 'middle'}">${clock(t)}</text>`
  }).join('')
  const bars = values
    .map((v, i) => {
      const bar = v ? Math.max(1.5, (30 * v) / peak) : 0
      return `<rect x="${x(i) + gap * 0.12}" y="${barBase - bar}" width="${gap * 0.76}" height="${bar}" rx="1" class="bar ${i + first === peakIndex ? 'highest' : ''}"/>`
    })
    .join('')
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
  let index = n - 1
  const show = (i: number) => {
    const cursor = $('#cursor')
    if (!cursor) return
    index = Math.max(0, Math.min(n - 1, i))
    node.setAttribute('aria-valuenow', String(index + first + 1))
    const pos = x(index + 1),
      amount = cumulative[index]!
    cursor.setAttribute('transform', 'translate(' + pos + ' 0)')
    cursor.setAttribute('visibility', 'visible')
    $('#cursor circle').setAttribute('cy', String(y(amount)))
    const end = start + (first + index + 1) * step
    const label = clock(end) + ' UTC'
    node.setAttribute('aria-valuetext', label + ', ' + format(amount, metric))
    tip.hidden = false
    tip.innerHTML = `<b>${label}</b>${line('Cumulative', format(amount, metric))}${line('Interval', format(values[index]!, metric))}<small>Open interval ${icon('upRight')}</small>`
    tip.style.left =
      node.offsetLeft +
      Math.max(
        4,
        Math.min(w - tip.offsetWidth, pos > w * 0.58 ? pos - tip.offsetWidth - 12 : pos + 12),
      ) +
      'px'
    tip.style.top = node.offsetTop + 8 + 'px'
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
      show(pointer(e))
      inspect(index + first)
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
