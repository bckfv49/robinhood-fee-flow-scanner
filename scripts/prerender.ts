import { chromium } from 'playwright'
import { readFile } from 'node:fs/promises'

// Render with the same code used for interactive updates. No network access or
// local history is needed. The worker stays idle until a visitor opens the site.
export async function prerender(html: string, app: string, worker: string, font: string) {
  const base = 'https://scanner.invalid/'
  const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || undefined })
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      serviceWorkers: 'block',
    })
    const page = await context.newPage()
    const files = new Map<string, { contentType: string; body: string | Buffer }>([
      [base, { contentType: 'text/html; charset=utf-8', body: html }],
      [
        new URL(app, base).href,
        { contentType: 'text/javascript', body: await readFile('dist/pages/' + app, 'utf8') },
      ],
      [new URL(worker, base).href, { contentType: 'text/javascript', body: 'export {}' }],
      [
        new URL(font, base).href,
        { contentType: 'font/woff2', body: await readFile('dist/pages/' + font) },
      ],
    ])
    await context.route('**/*', (route) => {
      const file = files.get(route.request().url())
      return file ? route.fulfill(file) : route.abort()
    })
    await page.goto(base)
    await page.waitForSelector('#rows [data-row]', { timeout: 8000 })
    // Use real narrow-screen ticks and labels instead of squeezing a desktop
    // time axis into a phone. Interactive rendering replaces both on startup.
    const chart = () => {
      const svg = document.querySelector('#chart svg')!
      svg.setAttribute('viewBox', '0 0 ' + svg.getAttribute('width') + ' ' + svg.getAttribute('height'))
      svg.setAttribute('preserveAspectRatio', 'none')
      return svg.outerHTML
    }
    await page.evaluate(() => document.fonts.ready)
    const mobile = (await page.evaluate(chart))
      .replace('<svg ', '<svg data-small="" ')
      .replaceAll('id="', 'id="small-')
      .replaceAll('url(#', 'url(#small-')
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.waitForFunction(
      () => Number(document.querySelector('#chart svg')?.getAttribute('width')) > 600,
    )
    await page.evaluate(chart)
    await page.evaluate((mobile) => {
      document.getElementById('chart')!.insertAdjacentHTML('beforeend', mobile)
      for (const option of document.querySelectorAll('option')) option.defaultSelected = option.selected
      document.getElementById('connection')!.hidden = true
    }, mobile)
    return await page.content()
  } finally {
    await browser.close()
  }
}
