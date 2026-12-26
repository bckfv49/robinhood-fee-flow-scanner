import { name, type Row } from '../src/model.ts'
import { escape, money, shareText, badge, percent } from './format.ts'

// Split the longer axis near half of the total fee weight.
function tiles(rows: Row[], x: number, y: number, width: number, height: number): string {
  const sum = rows.reduce((n, r) => n + r.lp!, 0)
  if (rows.length === 1) {
    const r = rows[0]!,
      weight = r.concentration ?? 0
    const amount = money(r.lp)
    const top = shareText(r.concentration) + ' top tx'
    const title = name(r) + ' ' + amount + ' v' + r.version + ' ' + percent(r.lastFee) + ' · ' + top
    const band = weight < 25 ? 0 : weight < 50 ? 1 : weight < 75 ? 2 : 3
    return `<button data-id="${r.id}" title="${escape(title)}" aria-label="${escape(title)}"
      class="tile tone-${band}" style="left:${x}px;top:${y}px;width:${width}px;height:${height}px">
      ${width > 46 && height > 30 ? `<strong>${escape(name(r))}</strong>` : ''}
      ${width > 68 && height > 58 ? `<span>${amount}</span>` : ''}
      ${width > 100 && height > 88 ? `<small>${badge(r.version)} ${percent(r.lastFee)}${width >= 182 || height >= 120 ? ' · <span>' + top + '</span>' : ''}</small>` : ''}
    </button>`
  }
  let n = 1,
    part = rows[0]!.lp!
  while (n < rows.length - 1 && Math.abs(sum / 2 - part - rows[n]!.lp!) < Math.abs(sum / 2 - part)) {
    part += rows[n++]!.lp!
  }
  const ratio = part / sum
  const dx = width >= height ? width * ratio : 0,
    dy = width >= height ? 0 : height * ratio
  return (
    tiles(rows.slice(0, n), x, y, dx || width, dy || height) +
    tiles(rows.slice(n), x + dx, y + dy, width - dx, height - dy)
  )
}
const legend = ['<25%', '25–50%', '50–75%', '75–100%']
  .map((l, i) => `<span><i class="tone-${i}"></i>${escape(l)}</span>`)
  .join('')
export function feeMap(container: HTMLElement, rows: Row[]) {
  const sorted = rows.filter((r) => r.lp !== null && r.lp > 0).sort((a, b) => b.lp! - a.lp!)
  const top = sorted.slice(0, container.clientWidth < 600 ? 12 : 24)
  if (!top.length) {
    container.innerHTML = '<div class="empty">No positive, priced LP fees to map</div>'
    return
  }
  let canvas = container.querySelector<HTMLElement>('.map-tiles')
  if (!canvas) {
    container.innerHTML =
      '<div class="map-header"><div></div><div class="legend">Top tx share ' +
      legend +
      '</div></div><div class="map-tiles"></div>'
    canvas = container.querySelector<HTMLElement>('.map-tiles')!
  }
  const title = container.querySelector<HTMLElement>('.map-header > div')!
  const text = `Top ${top.length} of ${sorted.length} pools with LP fees · Area shows fees in USD`
  if (title.textContent !== text) title.textContent = text
  canvas.innerHTML = tiles(top, 0, 0, canvas.clientWidth, canvas.clientHeight)
}
