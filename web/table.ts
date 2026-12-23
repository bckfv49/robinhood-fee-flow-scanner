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
export function renderRows(visible: Row[], view: View, pins: Set<string>, report: Report) {
  view.page = Math.min(view.page, Math.max(0, Math.ceil(visible.length / perPage) - 1))
  const { order, desc, page } = view
  const start = page * perPage
  const head = keys
    .map(
      (
        k,
      ) => `<th class="${k}" ${k === order ? 'aria-sort="' + (desc ? 'descending' : 'ascending') + '"' : ''}>
    <button data-sort="${k}" ${k === 'concentration' ? 'title="Share of fee yield from the largest transaction"' : ''}>${columns[k]}${icon(k === order ? (desc ? 'down' : 'up') : 'both')}</button></th>`,
    )
    .join('')
  $('#head').innerHTML =
    `<tr><th class="favorite"><span class="sr">Save</span></th><th>Pool</th><th class="activity" title="Fee yield over time, scaled to each pool’s peak">Activity</th><th class="tier">Swap fee</th>${head}<th class="go"></th></tr>`
  const window = period(report.seconds)
  $('#rows').innerHTML = visible
    .slice(start, start + perPage)
    .map((r) => {
      const active = pins.has(r.id)
      const diff = delta(r)
      const movement =
        diff === null
          ? ''
          : `<small title="Change in basis points vs. prior ${window}" class="movement ${diff > 0 ? 'gain' : diff < 0 ? 'loss' : ''}">${change(r)}</small>`
      return `<tr data-row="${r.id}">
      <td class="favorite"><button aria-label="${active ? 'Remove' : 'Save'} ${escape(name(r))}" data-pin="${r.id}" aria-pressed="${active}">${icon('star')}</button></td>
      <td><button class="pair" data-id="${r.id}">${pair(r)}${badge(r.version)}</button></td>
      <td class="activity" title="Fee yield over time, scaled to this pool’s peak">${activity(r, report)}</td>
      <td class="tier" title="Latest swap fee">${percent(r.lastFee)}${r.fee === dynamic ? ' *' : ''}</td>
      <td class="volume">${money(r.volume)}</td><td class="depth">${money(r.depth)}</td>
      <td class="swaps">${integer(r.swaps)}</td><td class="lp">${money(r.lp)}</td>
      <td class="concentration" title="Largest transaction’s share of fee yield">
        <span class="tx-share"><span class="track"><i style="width:${r.concentration ?? 0}%"></i></span>${shareText(r.concentration)}</span>
      </td>
      <td class="bps">${basis(r.bps)} <span>bp</span>${movement}<small class="compact-tx">Top tx ${shareText(r.concentration)}</small></td><td class="go">${icon('right')}</td>
    </tr>`
    })
    .join('')
  $('#pagination').innerHTML = !visible.length
    ? ''
    : `<span>${start + 1}–${Math.min(start + perPage, visible.length)} of ${visible.length} pools</span>
    <button aria-label="Previous page" data-page="-1" ${page ? '' : 'disabled'}>${icon('left')}</button>
    <button aria-label="Next page" data-page="1" ${start + perPage >= visible.length ? 'disabled' : ''}>${icon('right')}</button>`
}
