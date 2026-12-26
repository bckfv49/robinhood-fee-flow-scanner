import { crossings } from '../src/alerts.ts'
import { name, windows, type Report } from '../src/model.ts'
import { $, basis, clock, escape, icon, input, line, period, activeDuration } from './format.ts'
import { pools } from './source.ts'

export function alertSettings(d: Report, open: (title: string, html: string) => void) {
  const r = d.rule
  open(
    'Alerts',
    `
    ${line('Telegram', d.telegram ? 'Configured' : d.mode === 'replay' ? 'Off in snapshot' : d.webRpc ? 'Preview only' : 'Not configured')}
    <p>One alert on entering the rule after startup. A new crossing requires a drop below the threshold and a 30-minute cooldown.</p>
    <h3>Rule preview</h3>
    <p>Test the server rule on all indexed pools. Editing this form sends no messages.</p>
    <form id="alert-form">
      <div class="form-grid">
        <label>Rolling window<select name="window">${windows.map((s) => `<option value="${s}" ${s === r.window ? 'selected' : ''}>${s / 60} min</option>`).join('')}</select></label>
        ${input('Min. fee yield (bp)', 'bps', r.minBps)}
        ${input('Min. active depth ($)', 'depth', r.minDepth)}
        ${input('Min. swaps', 'swaps', r.minSwaps, '1', 1e9, 1)}
      </div>
      ${input('Max. yield from one transaction (%)', 'top', r.maxConcentration ?? 100, 'any', 100)}
      <label class="checkbox"><input type="checkbox" name="new" ${r.newOnly ? 'checked' : ''}>Created in the scanned batches</label>
      <div id="preview" aria-live="polite"></div>
      <h3>Configure Telegram</h3>
      <p>Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in the server’s .env file. Copy these thresholds into the file and restart the scanner to apply them.</p>
      <pre id="settings"></pre><button type="button" class="outlined" id="copy-rule">${icon('copy')}Copy thresholds</button>
    </form>
    <h3>Recent crossings</h3>
    ${d.hits.map((h) => line(escape(h.pair) + ' · v' + h.version, basis(h.bps) + ' bp · ' + clock(h.time) + ' UTC')).join('') || '<p>' + (d.mode === 'replay' || d.webRpc ? 'Run the server to deliver Telegram alerts.' : 'No crossings since startup.') + '</p>'}
  `,
  )
  const form = $<HTMLFormElement>('#alert-form')
  const preview = $('#preview')
  const cache = new Map<number, Promise<Report>>([[d.seconds, Promise.resolve(d)]])
  let revision = 0
  async function update() {
    const current = ++revision
    const f = new FormData(form)
    const valid = form.checkValidity()
    const btn = $<HTMLButtonElement>('#copy-rule')
    btn.disabled = !valid
    if (!valid) {
      preview.textContent = 'Check your limits'
      $('#settings').textContent = ''
      return
    }
    const rule = {
      window: Number(f.get('window')),
      minBps: Number(f.get('bps')),
      minDepth: Number(f.get('depth')),
      minSwaps: Number(f.get('swaps')),
      maxConcentration: Number(f.get('top')),
      newOnly: f.has('new'),
    }
    const template = [
      'ALERT_BPS=' + rule.minBps,
      'ALERT_SWAPS=' + rule.minSwaps,
      'ALERT_DEPTH=' + rule.minDepth,
      'ALERT_MAX_TX_PERCENT=' + rule.maxConcentration,
      'ALERT_SECONDS=' + rule.window,
      'ALERT_NEW_ONLY=' + rule.newOnly,
    ].join('\n')
    $('#settings').textContent = template
    btn.dataset.copy = template
    preview.textContent = 'Checking pools…'
    try {
      if (!cache.has(rule.window)) cache.set(rule.window, pools(rule.window, d))
      const report = await cache.get(rule.window)!
      if (current !== revision || !preview.isConnected) return
      const { entered } = crossings(report.rows, rule, new Set(), report.from)
      const length = activeDuration(report)
      const range = length < rule.window ? 'Partial · ' + period(length) : period(rule.window)
      preview.innerHTML = !report.end
        ? 'Waiting for completed blocks'
        : `<strong>${entered.length} matching pools</strong><small>${range} · ${clock(report.end)} UTC</small>
        ${entered
          .slice(0, 4)
          .map((row) => line(escape(name(row)) + ' · v' + row.version, basis(row.bps) + ' bp'))
          .join('')}
        ${!entered.length && rule.newOnly ? '<p>Try including older pools to widen the search.</p>' : ''}`
    } catch {
      cache.delete(rule.window)
      if (current === revision) preview.textContent = 'Preview unavailable. Edit the rule to retry.'
    }
  }
  form.oninput = () => void update()
  form.onsubmit = (e) => e.preventDefault()
  void update()
}
