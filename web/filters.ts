import type { Report } from '../src/model.ts'
import { $, escape, icon, input, integer } from './format.ts'
import {
  type View,
  type Filters,
  all,
  fields,
  filtered,
  presets,
  presetOf,
  decodeView,
  encodeView,
} from './selection.ts'

const key = 'fee-flow:screens'
const stored = new Map<string, string>()
try {
  const saved = JSON.parse(localStorage.getItem(key) ?? '[]')
  if (Array.isArray(saved))
    for (const entry of saved.slice(0, 20)) {
      if (Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string')
        stored.set(entry[0].slice(0, 32), entry[1])
    }
} catch {}
function persist() {
  try {
    localStorage.setItem(key, JSON.stringify([...stored]))
    return true
  } catch {
    return false
  }
}
function nameOf(view: View, report: Report, metric: number) {
  if (!stored.size) return
  const value = String(encodeView(view, report.seconds, metric))
  return [...stored].find(([, v]) => v === value)?.[0]
}
let optionsKey = ''
export function screens(view: View, report: Report, metric: number) {
  const el = $<HTMLSelectElement>('#screens')
  const saved = nameOf(view, report, metric)
  const active = presetOf(view.filters)
  const key = JSON.stringify([!active && !saved, ...stored.keys()])
  if (key !== optionsKey) {
    optionsKey = key
    const options = Object.keys(presets).map((n) => new Option(n, 'preset:' + n))
    if (!active && !saved) options.unshift(new Option('Custom filters', 'custom'))
    for (const name of stored.keys()) options.push(new Option('Saved · ' + name, 'saved:' + name))
    el.replaceChildren(...options)
  }
  el.value = saved ? 'saved:' + saved : active ? 'preset:' + active : 'custom'
}
export function applyScreen(value: string) {
  if (value.startsWith('saved:')) {
    const item = stored.get(value.slice(6))
    if (item) return decodeView(new URLSearchParams(item))
  }
  if (value.startsWith('preset:') && Object.hasOwn(presets, value.slice(7)))
    return { filters: presets[value.slice(7)]! }
}

export function editFilters(
  open: (title: string, html: string) => void,
  view: View,
  d: Report,
  metric: number,
  pins: Set<string> | undefined,
  apply: (filters: Filters) => void,
  toast: (message: string) => void,
) {
  const f = view.filters
  const saved = nameOf(view, d, metric)
  open(
    'Pool filters',
    `
    <form id="pool-filters">
      <div class="form-grid">
        ${input('Min. active depth ($)', 'minDepth', f.minDepth)}
        ${input('Min. volume ($)', 'minVolume', f.minVolume)}
        ${input('Min. LP fees ($)', 'minLP', f.minLP)}
        ${input('Min. fee yield (bp)', 'minBps', f.minBps)}
        ${input('Min. swaps', 'minSwaps', f.minSwaps, '1')}
        ${input('Min. transactions', 'minTransactions', f.minTransactions, '1')}
      </div>
      ${input('Max. yield from one transaction (%)', 'maxConcentration', f.maxConcentration, 'any', 100)}
      <p>Set a lower limit to filter out pools where one transaction accounts for most of the fee yield.</p>
      <label class="checkbox"><input type="checkbox" name="newOnly" ${f.newOnly ? 'checked' : ''}>Created in the scanned batches</label>
      <label class="checkbox"><input type="checkbox" name="noHooks" ${f.noHooks ? 'checked' : ''}>Exclude v4 pools with hooks</label>
      <p>Set all dollar minimums to zero to include unpriced pools.</p>
      <div class="actions"><button type="submit" class="primary" id="apply"></button>
      <button type="button" class="outlined" id="remove">Clear filters</button></div>
      <h3>Saved screens</h3>
      <p>Keep this search, sort order, filters, metric and window in this browser.</p>
      <div class="save-screen"><input aria-label="Screen name" placeholder="Screen name" name="title" maxlength="32" value="${escape(saved ?? '')}"><button type="button" class="outlined" id="save-screen">${icon('save')}Save</button></div>
      <div id="saved-screens"></div>
    </form>`,
  )
  const form = $<HTMLFormElement>('#pool-filters')
  const title = form.querySelector<HTMLInputElement>('[name=title]')!
  const filters = () => {
    const fd = new FormData(form)
    const result = { ...all }
    for (const k of fields) {
      if (k === 'newOnly' || k === 'noHooks') result[k] = fd.has(k)
      else result[k] = Number(fd.get(k))
    }
    return result
  }
  const preview = () => {
    const valid = form.checkValidity()
    const button = $<HTMLButtonElement>('#apply')
    button.disabled = !valid
    button.textContent = valid
      ? 'Show ' + integer(filtered(d, { ...view, filters: filters() }, pins).length) + ' pools'
      : 'Check values'
  }
  const list = () => {
    const holder = $('#saved-screens')
    holder.innerHTML = [...stored.keys()]
      .map(
        (name, i) => `<div class="line"><span>${escape(name)}</span>
      <button type="button" aria-label="Delete ${escape(name)}" data-remove="${i}">${icon('trash')}</button></div>`,
      )
      .join('')
    holder.onclick = (e) => {
      const btn = (e.target as Element).closest<HTMLElement>('[data-remove]')
      if (!btn) return
      const name = [...stored.keys()][Number(btn.dataset.remove)]
      if (!name) return
      stored.delete(name)
      if (!persist()) toast('Only removed for this session')
      list()
      screens(view, d, metric)
    }
  }
  form.oninput = (event) => {
    if (event.target !== title) preview()
  }
  form.onsubmit = (e) => {
    e.preventDefault()
    apply(filters())
  }
  $('#remove').onclick = () => apply({ ...all })
  $('#save-screen').onclick = () => {
    if (!form.reportValidity()) return
    const name = title.value.trim()
    if (!name) {
      title.focus()
      toast('Enter a screen name')
      return
    }
    if (!stored.has(name) && stored.size >= 20) {
      toast('Remove a screen before saving another')
      return
    }
    const chosen = filters()
    stored.set(name, String(encodeView({ ...view, filters: chosen }, d.seconds, metric)))
    const ok = persist()
    apply(chosen)
    toast(ok ? 'Screen saved' : 'Saved for this session only')
  }
  preview()
  list()
}
