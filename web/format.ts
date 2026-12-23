import {
  createElement,
  ScanLine,
  Bell,
  Star,
  Layers,
  BookOpen,
  Download,
  Search,
  SlidersHorizontal,
  ArrowUpRight,
  X,
  ArrowUp,
  ArrowDown,
  ChevronsUpDown,
  ChevronRight,
  ChevronLeft,
  Copy,
  Info,
  Clock,
  Pause,
  Play,
  FileChartColumn,
  Printer,
  ArrowRight,
  GitCompareArrows,
  Link2,
  ArrowLeft,
  Plus,
  Trash2,
  Bookmark,
  LayoutDashboard,
  Table2,
  ChevronDown,
} from 'lucide'
import { delta } from './selection.ts'
import type { Row } from '../src/model.ts'
import { native, weth, usdG, short, type Asset, type Pool } from '../src/model.ts'

const icons = {
  scan: ScanLine,
  bell: Bell,
  star: Star,
  layers: Layers,
  book: BookOpen,
  download: Download,
  search: Search,
  filter: SlidersHorizontal,
  upRight: ArrowUpRight,
  x: X,
  up: ArrowUp,
  down: ArrowDown,
  both: ChevronsUpDown,
  right: ChevronRight,
  left: ChevronLeft,
  copy: Copy,
  info: Info,
  clock: Clock,
  pause: Pause,
  play: Play,
  report: FileChartColumn,
  print: Printer,
  arrow: ArrowRight,
  compare: GitCompareArrows,
  share: Link2,
  back: ArrowLeft,
  plus: Plus,
  trash: Trash2,
  save: Bookmark,
  map: LayoutDashboard,
  table: Table2,
  chevron: ChevronDown,
}
const svg = new Map<string, string>()
export function icon(key: keyof typeof icons) {
  const cached = svg.get(key)
  if (cached) return cached
  const result = createElement(icons[key], {
    width: '18',
    height: '18',
    'aria-hidden': 'true',
    'stroke-width': '1.5',
  }).outerHTML
  svg.set(key, result)
  return result
}
export function decorate() {
  for (const node of document.querySelectorAll<HTMLElement>('[data-icon]'))
    node.outerHTML = icon(node.dataset.icon as keyof typeof icons)
}
export const $ = <T extends HTMLElement = HTMLElement>(selector: string) =>
  document.querySelector<T>(selector)!
export const escape = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
const formatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
const cash = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const integer = (n: number) => formatter.format(n)
export const money = (n: number | null) =>
  n === null ? '—' : n > 0 && n < 0.01 ? '<$0.01' : '$' + cash.format(n)
export const precise = (n: number | null) =>
  n === null ? 'Unpriced' : n > 0 && n < 0.01 ? '$' + n.toPrecision(3) : money(n)
export const basis = (n: number) => (n > 0 && n < 0.01 ? '<0.01' : cash.format(n))
export const percent = (n: number) => Number((n / 10000).toFixed(6)) + '%'
export const clock = (n: number) => new Date(n * 1000).toISOString().slice(11, 19)
const utcDate = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})
export const date = (n: number) => utcDate.format(n * 1000)
export const link = (url: string, label: string) =>
  `<a class="link" href="${escape(url)}" target="_blank" rel="noopener noreferrer">${escape(label)} ${icon('upRight')}</a>`
export const line = (label: string, value: string) =>
  `<div class="line"><span>${label}</span><strong>${value}</strong></div>`
export const badge = (v: number) => `<span class="badge">v${v}</span>`

function coin(a: Asset) {
  if (a.address === native || a.address === weth)
    return `<span class="coin eth"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M12 1 5 12l7 4 7-4zm0 17-7-4 7 9 7-9z"/><path fill="#10132c" opacity=".38" d="M12 1v15l7-4zm0 17v5l7-9z"/></svg></span>`
  if (a.address === usdG) return '<span class="coin usdg">$</span>'
  const tone = parseInt(a.address.slice(-2), 16) % 7
  return `<span class="coin c${tone}">${escape(a.symbol.replace(/^\$/, '').slice(0, 2))}</span>`
}

export const pair = (p: Pool) =>
  `<span class="tokens" aria-hidden="true">${p.assets.map(coin).join('')}</span><span class="pair-name">${escape(p.assets[0].symbol)}<span class="slash"> / </span>${escape(p.assets[1].symbol)}<small>${short(p.id)}</small></span>`
export function csv(values: (string | number | null)[][]) {
  return values
    .map((row) =>
      row
        .map((cell) => {
          let s = String(cell ?? '')
          if (typeof cell === 'string' && /^[=+@\-\t\r]/.test(s)) s = "'" + s
          return '"' + s.replaceAll('"', '""') + '"'
        })
        .join(','),
    )
    .join('\r\n')
}
export const shareText = (v: number | null) =>
  v === null
    ? '—'
    : (v > 0 && v < 0.1 ? '<0.1' : v > 99.9 && v < 100 - 1e-8 ? '>99.9' : Number(v.toFixed(1))) + '%'
export function change(r: Row) {
  const d = delta(r)
  if (d === null) return '—'
  return (d > 0 ? '+' : d < 0 ? '−' : '') + basis(Math.abs(d)) + ' bp'
}
export function period(seconds: number) {
  if (seconds < 60) return seconds + 's'
  if (seconds % 3600 === 0) return seconds / 3600 + 'h'
  return Math.floor(seconds / 60) + 'm' + (seconds % 60 ? ' ' + (seconds % 60) + 's' : '')
}
export const activeDuration = (r: { start: number; end: number }) =>
  r.end ? Math.max(0, r.end - r.start + 1) : 0
export function download(rows: (string | number | null)[][], filename: string) {
  downloadFile(csv(rows), filename, 'text/csv;charset=utf-8')
}
export function downloadFile(content: string, filename: string, type: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([content], { type }))
  a.download = filename
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
export const input = (label: string, key: string, value: number, step = 'any', max = 1e9, min = 0) =>
  `<label>${label}<input type="number" step="${step}" required min="${min}" max="${max}" name="${key}" value="${value}"></label>`
