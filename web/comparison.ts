import { bucketCount, name, short, type Row, type Report } from '../src/model.ts'
import {
  $,
  escape,
  icon,
  integer,
  percent,
  basis,
  money,
  shareText,
  clock,
  change,
  period,
  activeDuration,
} from './format.ts'
import { matches } from './selection.ts'

type Metric = 1 | 2 | 3 | 4
const labels = { 1: 'LP fees', 2: 'Volume', 3: 'Swaps', 4: 'Fee yield' }
const value = (n: number, m: Metric) => (m === 4 ? basis(n) + ' bp' : m === 3 ? integer(n) : money(n))

export function chart(rows: Row[], d: Report, m: Metric) {
  const amount = rows.map((row) => {
    if (m < 3 && row.lp === null) return null
    const bins = Array<number>(bucketCount).fill(0)
    for (const b of row.series) bins[b[0]] = (bins[b[0]] ?? 0) + b[m]
    let sum = 0
    return bins.map((b) => (sum += b))
  })
  const max = Math.max(0, ...amount.map((a) => a?.at(-1) ?? 0))
  const first = Math.max(0, bucketCount - Math.ceil((d.end - d.start + 1) / d.bucketSeconds))
  const total = bucketCount - first
  const lines = amount
    .map((values, i) => {
      if (!values) return ''
      const points = values
        .slice(first)
        .map((v, j) => 'L' + ((j + 1) * 800) / total + ' ' + (168 - (v / (max || 1)) * 156))
        .join(' ')
      return `<path class="stroke-${i}" d="M0 168 ${points}" fill="none" stroke-width="2.5" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`
    })
    .join('')
  return `<div class="compare-plot">
    <div>${value(max, m)}</div>
    <svg viewBox="0 0 800 180" preserveAspectRatio="none" role="img" aria-label="Cumulative ${labels[m]} by selected pool">
    <path d="M0 12H800M0 64H800M0 116H800M0 168H800" stroke="var(--edge)" stroke-dasharray="4 4"/>${lines}</svg>
    <div><span>${clock(d.start)} UTC</span><span>${clock(d.end)} UTC</span></div></div>`
}
export function compare(
  root: HTMLElement,
  d: Report,
  ids: Set<string>,
  share: () => void,
  toast: (text: string) => void,
  initialMetric: Metric = 4,
) {
  let metric = initialMetric
  const add = () => {
    const q = $<HTMLInputElement>('#find-pool')
    const results = $('#choices')
    const options = d.rows.filter((r) => !ids.has(r.id) && matches(r, q.value)).slice(0, 6)
    results.innerHTML =
      options
        .map(
          (r) =>
            `<button data-choose="${r.id}">${escape(name(r))} · v${r.version} · ${percent(r.lastFee)} <small>${short(r.id)}</small> ${icon('plus')}</button>`,
        )
        .join('') || '<p>No matching pools</p>'
    results.hidden = false
  }
  const update = () => {
    const rows = [...ids].map((id) => d.rows.find((r) => r.id === id)).filter((r): r is Row => !!r)
    const missing = [...ids].filter((id) => !rows.some((r) => r.id === id))
    const metricRow = (label: string, get: (r: Row) => string) =>
      `<tr><th scope="row">${label}</th>${rows.map((r) => '<td>' + get(r) + '</td>').join('')}</tr>`
    const previous = rows.some((r) => r.previousBps !== null)
    root.innerHTML = `
      <div class="compare-tools"><span>${period(activeDuration(d))} ending ${clock(d.end)} UTC</span><button id="compare-link" class="outlined" ${rows.length ? '' : 'disabled'}>${icon('share')}Share</button></div>
      <div class="compare-search">
        ${
          ids.size < 3
            ? `<input id="find-pool" type="search" autocomplete="off" placeholder="Add a pool by token or address" aria-label="Add a pool" maxlength="96">
        <div id="choices" hidden></div>`
            : '<small>Remove a pool to replace it</small>'
        }
      </div>
      ${missing.map((id) => `<button class="missing" data-drop="${id}">${short(id)} · No activity in this window ${icon('x')}</button>`).join('')}
      ${
        rows.length
          ? `<div id="compare-metrics" class="segments" role="group" aria-label="Comparison metric">
        ${([4, 1, 2, 3] as const).map((m) => `<button data-axis="${m}" aria-pressed="${m === metric}">${labels[m]}</button>`).join('')}
      </div>${chart(rows, d, metric)}
      <div class="compare-grid"><table aria-label="Pool comparison">
        <thead><tr><th>Pool</th>${rows.map((r, i) => `<th><button data-drop="${r.id}" aria-label="Remove ${escape(name(r))} from comparison">${icon('x')}</button><span class="ink-${i}">${escape(name(r))}</span><small>v${r.version} · ${short(r.id)}</small></th>`).join('')}</tr></thead>
        <tbody>
        ${metricRow('Fee yield', (r) => basis(r.bps) + ' bp')}
        ${previous ? metricRow('vs. prior ' + period(d.seconds), change) : ''}
        ${metricRow('Top tx share', (r) => shareText(r.concentration))}
        ${metricRow('Without top tx', (r) => basis(Math.max(0, r.bps - r.largestBps)) + ' bp')}
        ${metricRow('LP fees', (r) => money(r.lp))}
        ${metricRow('Volume', (r) => money(r.volume))}
        ${metricRow('Active depth', (r) => money(r.depth))}
        ${metricRow('Swap fee', (r) => percent(r.lastFee))}
        ${metricRow('Transactions', (r) => integer(r.transactions))}
        ${metricRow('Swaps', (r) => integer(r.swaps))}
        ${metricRow('Inspect', (r) => `<button data-compare-pool="${r.id}">Swaps ${icon('upRight')}</button>`)}
        </tbody></table></div>
        <p>Top tx share is the fraction of fee yield from one transaction. “Without top tx” subtracts that contribution from the observed total.</p>
        ${metric < 3 && rows.some((r) => r.lp === null) ? '<p>Unpriced pools are omitted from this chart.</p>' : ''}`
          : '<p>Choose up to three pools. You can compare versions, fee tiers or unrelated pairs.</p>'
      }
    `
    $('#compare-link').onclick = share
    const field = $<HTMLInputElement>('#find-pool')
    if (field) {
      field.oninput = field.onfocus = add
      field.onkeydown = (e) => {
        if (e.key === 'Escape' && !$('#choices').hidden) {
          e.preventDefault()
          $('#choices').hidden = true
        }
        if (e.key === 'Enter') {
          e.preventDefault()
          $('#choices button')?.click()
        }
      }
    }
    for (const button of root.querySelectorAll<HTMLButtonElement>('[data-compare-pool]'))
      button.dataset.axisValue = String(metric)
  }
  root.onclick = (e) => {
    const button = (e.target as Element).closest('button')
    if (!button?.dataset.choose && !button?.dataset.drop && !button?.dataset.axis) {
      if (!(e.target as Element).closest('.compare-search') && $('#choices')) $('#choices').hidden = true
      return
    }
    const { drop, choose, axis } = button.dataset
    if (drop) ids.delete(drop)
    if (choose) {
      if (ids.size >= 3) {
        toast('Compare up to three pools')
        return
      }
      ids.add(choose)
    }
    if (axis) metric = Number(axis) as Metric
    update()
    if (axis) $('#compare-metrics [aria-pressed=true]').focus({ preventScroll: true })
  }
  update()
}
