import { bucketCount, explorer, name, short, type Report, type Row } from '../src/model.ts'
import {
  $,
  activeDuration,
  basis,
  clock,
  date,
  downloadFile,
  escape,
  icon,
  integer,
  money,
  period,
  shareText,
} from './format.ts'
import { aggregate, labels, timeRange } from './market.ts'
import { columns, presetOf, type View } from './selection.ts'

function reportChart(d: Report, summary: ReturnType<typeof aggregate>, metric: number) {
  const { bins, total, peak, peakIndex } = summary
  if (!total) return ''
  const start = Math.max(0, bucketCount - Math.ceil(activeDuration(d) / d.bucketSeconds))
  const step = 800 / (bucketCount - start)
  let sum = 0,
    path = 'M0 104'
  const bars = bins
    .slice(start)
    .map((value, i) => {
      sum += value
      path += 'L' + ((i + 1) * step).toFixed(2) + ' ' + (104 - (98 * sum) / total).toFixed(2)
      const height = (26 * value) / peak
      return (
        '<rect x="' +
        (i + 0.1) * step +
        '" y="' +
        (140 - height) +
        '" width="' +
        step * 0.8 +
        '" height="' +
        height +
        '" fill="' +
        (i + start === peakIndex ? '#846309' : '#b9bfc2') +
        '"/>'
      )
    })
    .join('')
  const range = timeRange(d, peakIndex)
  return `<section class="plot">
  <div class="legend"><strong>${labels[metric]} · cumulative</strong><span>Peak interval &nbsp; ${metric === 2 ? integer(peak) + ' swaps' : money(peak)} · ${clock(range.start)}–${clock(range.end)}</span></div>
  <svg width="100%" viewBox="0 0 800 144" role="img" aria-label="Cumulative ${labels[metric]} with individual intervals">
   <path d="M0 6H800M0 55H800M0 104H800" stroke="#d4d7da" stroke-dasharray="3 4"/>
   <path d="${path}V104H0Z" fill="#ffda3b" fill-opacity=".26"/>
   <path d="${path}" fill="none" stroke="#705600" stroke-width="2.4" stroke-linejoin="round"/>${bars}
  </svg>
  <div class="legend"><span>${clock(d.start)} UTC</span><span>${clock(d.end)} UTC</span></div>
 </section>`
}

const stylesheet = `
 *{box-sizing:border-box}
 body{margin:0;color:#17191e;background:#fff;font:14px/1.5 system-ui,sans-serif;font-variant-numeric:tabular-nums}
 main{max-width:980px;margin:0 auto;padding:32px}
 header,.legend,.brand,.metrics{display:flex;align-items:center;justify-content:space-between;gap:12px}
 header{border-bottom:2px solid #17191e;padding-bottom:16px}
 .brand{font-weight:650;font-size:20px;gap:8px}
 .brand img{width:36px;padding:4px;background:#17191e;border-radius:6px;print-color-adjust:exact}
 header>span{font-size:13px;text-align:right}
 h1{overflow-wrap:anywhere;font-size:28px;line-height:1.2;letter-spacing:-.7px;margin:24px 0 4px;font-weight:600}
 p{text-wrap:pretty}p,.legend,footer,small{font-size:13px;color:#535961;margin:0}
 .metrics{margin:24px 0;align-items:start}
 .metrics section{min-width:0}
 .metrics b{display:block;font-size:22px;font-weight:550;overflow-wrap:anywhere}
 .plot{margin:20px 0 24px;break-inside:avoid}
 .plot svg{display:block;margin:8px auto}
 .legend strong{color:#17191e}
 .scroll{overflow:auto}
 table{width:100%;border-collapse:collapse;min-width:610px;text-align:right;font-size:13px;margin:12px 0}
 td,th{padding:9px 6px;border-bottom:1px solid #dfe1e3;vertical-align:middle}
 thead{display:table-header-group}
 td:first-child,th:first-child{text-align:left;padding-left:0;width:30%;overflow-wrap:anywhere}
 td:last-child,th:last-child{padding-right:0}
 th{border-block:1px solid #8e949b;font-size:12px}
 td small{display:block;font:11px/1.5 monospace}
 tr,footer{break-inside:avoid}
 a{color:inherit;text-decoration:underline;text-underline-offset:2px}
 footer{margin-top:20px;font-size:12px;overflow-wrap:anywhere}
 footer p{margin:6px 0;font-size:inherit}
 @media screen and (max-width:680px){main{padding:16px}.metrics{display:grid;grid-template-columns:1fr 1fr}.legend{font-size:12px;flex-wrap:wrap;gap:4px}h1{font-size:23px}.brand{white-space:nowrap}header>span{font-size:11px}
  main>p{text-wrap:balance}
  table,tbody{display:block;min-width:0}
  thead{position:absolute;height:1px;width:1px;overflow:hidden;clip-path:inset(50%)}
  tr{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px 6px;border-top:1px solid #bec3c9;padding:14px 0}
  tr:last-child{border-bottom:1px solid #bec3c9}
  td{text-align:left;padding:0;border:0;overflow-wrap:anywhere}
  td:first-child{grid-column:1/-1;width:auto;display:flex;justify-content:space-between;align-items:baseline;gap:8px;font-size:14px}
  td small{white-space:nowrap}
  td[data-label]::before{content:attr(data-label);font-size:12px;display:block;color:#545a61}
  td:nth-child(3n+1){text-align:right}
 }
 @page{size:auto;margin:14mm}
 @media print{main{padding:0}.scroll{overflow:visible}table{min-width:0;font-size:10px}th,td small{font-size:10px}td{padding:6px 4px}.plot{margin:16px 0}.plot svg{height:104px}.metrics{display:flex;margin:14px 0}.metrics b{font-size:17px}h1{font-size:22px;margin-top:16px}.legend{font-size:11px}}
`

export function reportHTML(
  rows: Row[],
  d: Report,
  view: View,
  metric: number,
  mark = '',
  watching = false,
) {
  const values = aggregate(rows, metric)
  const { totals, priced } = values
  const observed = activeDuration(d)
  const last = clock(d.end) + ' UTC'
  const range =
    date(d.start) +
    ' · ' +
    clock(d.start) +
    '–' +
    (date(d.start) === date(d.end) ? '' : date(d.end) + ' ') +
    last
  const source =
    d.mode === 'replay'
      ? 'Recorded swaps'
      : d.mode === 'stale'
        ? 'Last available data'
        : 'On-chain swaps'
  const heading = rows.length === 1 ? escape(name(rows[0]!)) + ' · pool report' : 'Pool activity report'
  const link = (href: string, label: string) =>
    '<a target="_blank" rel="noopener noreferrer" href="' + escape(href) + '">' + escape(label) + '</a>'
  const amount = (n: number) => (priced ? money(n) : '—')
  const scanner =
    'https://bckfv49.github.io/robinhood-fee-flow-scanner/' +
    (d.mode === 'replay' && !d.opening ? 'snapshot.html' : '')
  const cells = rows
    .map(
      (r) => `<tr>
  <td><strong>${escape(name(r))}</strong><small title="${escape(r.id)}">v${r.version} · ${r.version === 3 ? link(explorer + '/address/' + r.id, short(r.id)) : link(scanner + '#seconds=' + d.seconds + '&pool=' + r.id, short(r.id))}</small></td>
  <td data-label="Swaps">${integer(r.swaps)}</td><td data-label="Volume">${money(r.volume)}</td><td data-label="Active depth">${money(r.depth)}</td><td data-label="LP fees">${money(r.lp)}</td>
  <td data-label="Top tx">${r.largestTx ? link(explorer + '/tx/' + r.largestTx, shareText(r.concentration)) : '—'}</td>
  <td data-label="Fee yield"><strong>${basis(r.bps)} bp</strong></td></tr>`,
    )
    .join('')
  const f = view.filters
  const rules = [
    view.version ? 'v' + view.version : 'v3 &amp; v4',
    watching ? 'Watchlist' : '',
    watching && presetOf(f) === 'All pools' ? '' : presetOf(f) || 'Custom filters',
    f.newOnly && presetOf(f) !== 'New pools' ? 'Created in indexed batches' : '',
    f.minDepth ? 'Depth ≥ ' + money(f.minDepth) : '',
    f.minSwaps ? 'Swaps ≥ ' + f.minSwaps : '',
    f.minLP ? 'LP fees ≥ ' + money(f.minLP) : '',
    f.minVolume ? 'Volume ≥ ' + money(f.minVolume) : '',
    f.minTransactions ? 'Transactions ≥ ' + f.minTransactions : '',
    f.minBps ? 'Yield ≥ ' + f.minBps + ' bp' : '',
    f.maxConcentration < 100 ? 'Top tx ≤ ' + f.maxConcentration + '%' : '',
    f.noHooks ? 'No hooks' : '',
    view.query ? 'Search filtered' : '',
    columns[view.order] + (view.desc ? ' ↓' : ' ↑'),
  ]
    .filter(Boolean)
    .join(' · ')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
${mark ? '<link rel="icon" href="' + escape(mark) + '">' : ''}
<title>Fee Flow · ${date(d.end)} · ${last}</title><style>${stylesheet}</style></head>
<body><main>
<header><div class="brand">${mark ? '<img alt="" src="' + escape(mark) + '">' : ''}Fee Flow</div><span>Robinhood Chain · 4663<br>Uniswap v3 &amp; v4</span></header>
<h1>${heading}</h1>
<p>${source} · ${range} · ${period(observed)}&nbsp;covered${observed < d.seconds && !(d.mode === 'replay' && !d.opening && d.seconds === 3600 && d.availableSeconds <= 3600) ? ' of ' + period(d.seconds) : ''}</p>
<div class="metrics">
 <section><small>Estimated LP fees</small><b>${amount(totals[0])}</b></section>
 <section><small>Swap volume</small><b>${amount(totals[1])}</b></section>
 <section><small>Swaps</small><b>${integer(totals[2])}</b></section>
 <section><small>Pools</small><b>${integer(rows.length)}</b></section>
</div>
${reportChart(d, values, metric)}
<p>${rules}</p>
<div class="scroll"><table>
<thead><tr><th>Selected pools</th><th>Swaps</th><th>Volume</th><th>Active depth</th><th>LP fees</th><th>Top tx</th><th>Fee yield</th></tr></thead>
<tbody>${cells}</tbody></table></div>
<footer>
<p>${link(explorer + '/block/' + d.block, 'Block ' + integer(d.block))} · ${priced} of ${rows.length} pools priced in USD</p>
<p>Fee yield sums the estimated LP fee divided by modeled active depth after each swap. One basis point equals 0.01%. Top tx links to the transaction with the largest share of that yield. Estimates exclude gas and changes in token value.</p>
<p>${link('https://github.com/bckfv49/robinhood-fee-flow-scanner/blob/main/docs/method.md', 'Calculation method')} · ${link('https://bckfv49.github.io/robinhood-fee-flow-scanner/', 'Open live scanner')}</p>
${d.blockHash ? '<small>' + escape(d.blockHash) + '</small>' : ''}
</footer></main></body></html>`
}

export function openReport(
  open: (title: string, html: string) => void,
  dialog: HTMLDialogElement,
  rows: Row[],
  d: Report,
  view: View,
  metric: number,
  watching: boolean,
) {
  const logo = document.querySelector<HTMLImageElement>('.brand img')!
  const html = reportHTML(
    rows,
    d,
    view,
    metric,
    logo.src.startsWith('data:image/svg+xml') ? logo.src : '',
    watching,
  )
  open(
    'Pool report',
    `<div class="report-tools">
 <button class="primary" id="save-report">${icon('download')}Save HTML</button>
 <button class="outlined" id="print-report">${icon('print')}Print / PDF</button></div>
 <p>${rows.length} selected ${rows.length === 1 ? 'pool' : 'pools'} · Block ${integer(d.block)} · Fixed values at ${clock(d.end)} UTC</p>
 <iframe title="Pool report preview" id="report-preview" sandbox="allow-same-origin allow-modals allow-popups allow-popups-to-escape-sandbox"></iframe>`,
  )
  dialog.classList.add('wide')
  const frame = $<HTMLIFrameElement>('#report-preview')
  frame.srcdoc = html
  $('#save-report').onclick = () =>
    downloadFile(html, 'fee-flow-' + d.block + '.html', 'text/html;charset=utf-8')
  $('#print-report').onclick = () => frame.contentWindow?.print()
}
