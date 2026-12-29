import { siteLinks } from '../src/links.ts'
import { gunzipSync } from 'node:zlib'
import { replay } from '../src/ranking.ts'
import { packPeriods } from '../web/periods.ts'
import { windows, type Page } from '../src/model.ts'
import { prerender } from './prerender.ts'
import { validArchive } from '../web/history.ts'
import { cacheScript } from './cache.ts'
import { select, defaultView } from '../web/selection.ts'
import { reportHTML } from '../web/report.ts'
import { endpoints } from '../web/providers.ts'
import { build } from 'esbuild'
import { readFile, writeFile, copyFile, mkdir, rm } from 'node:fs/promises'
import { resolve, basename } from 'node:path'

const dir = 'dist/pages'
const font = 'node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2'
await rm(dir, { recursive: true, force: true })
await mkdir(dir, { recursive: true })
const worker = await build({
  entryPoints: ['web/scanner.ts'],
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  format: 'esm',
  minify: true,
  outdir: dir,
  entryNames: '[name]-[hash]',
  metafile: true,
})
const moduleURL = './' + basename(Object.keys(worker.metafile.outputs)[0]!)
const result = await build({
  define: { SCANNER_MODULE: JSON.stringify(moduleURL) },
  entryPoints: ['web/app.ts', 'web/app.css'],
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  format: 'esm',
  minify: true,
  outdir: dir,
  entryNames: '[name]-[hash]',
  assetNames: '[name]-[hash]',
  loader: { '.woff2': 'file' },
  metafile: true,
  plugins: [
    {
      name: 'pages',
      setup(ctx) {
        ctx.onResolve({ filter: /^\.\/source\.ts$/ }, () => ({ path: resolve('web/pages.ts') }))
        ctx.onResolve({ filter: /^\/geist\.woff2$/ }, () => ({ path: resolve(font) }))
      },
    },
  ],
})
const asset = (extension: string) => {
  const path = Object.keys(result.metafile.outputs).find((p) => p.endsWith(extension))
  if (!path) throw Error('Missing asset ' + extension)
  return './' + basename(path)
}
const mark = 'data:image/svg+xml;base64,' + (await readFile('web/mark.svg')).toString('base64')
const recording: Page[] = JSON.parse(gunzipSync(await readFile('data/mainnet.json.gz')).toString())
const report = replay(recording, 300)
const opening: Page[] = process.argv.includes('--fresh')
  ? JSON.parse(await readFile('dist/opening.json', 'utf8'))
  : recording.slice(-4)
// Give the first document all four reports. The raw transactions load separately.
function data(id: string, value: unknown) {
  return (
    '<script type="application/json" id="' +
    id +
    '">' +
    JSON.stringify(value).replaceAll('<', '\\u003c') +
    '</script>'
  )
}
let periods = ''
if (process.argv.includes('--fresh') || process.argv.includes('--archive')) {
  const packed = await readFile('dist/history.json.gz').catch(() => undefined)
  if (packed) {
    const pages: Page[] = JSON.parse(gunzipSync(packed).toString())
    const end = pages.at(-1)!.end
    if (!validArchive(pages) || end - pages[0]!.start < 3600) throw Error('Invalid hourly archive')
    // A verified hour is still useful if the smaller opening capture failed.
    const reference = process.argv.includes('--fresh') ? opening.at(-1)!.end : Date.now() / 1000
    if (Math.abs(end - reference) < 3600) {
      await writeFile(dir + '/history.json.gz', packed)
      periods = data(
        'periods',
        packPeriods(windows.map((seconds) => ({ ...replay(pages, seconds), archived: true }))),
      )
    }
  }
}
// Keep the visible screen first in the response. Escape markup in token names
// even though this is a non-executable JSON data block.
const styles = await readFile(dir + '/' + asset('.css'), 'utf8')
const view = defaultView()
const html = siteLinks(await readFile('web/index.html', 'utf8'))
  .replace('class="brand" href="/"', 'class="brand" href="./"')
  .replace('src="/mark.svg"', 'src="' + mark + '"')
  .replace('href="/mark.svg"', 'href="./mark.svg"')
  .replace('/app.js', asset('.js'))
  .replace(/<link rel="stylesheet"[^>]+>/, () => '<style>' + styles + '</style>')
  .replace('/geist.woff2', asset('.woff2'))
  .replace('<html lang="en">', periods ? '<html lang="en" data-history>' : '<html lang="en">')
  .replace(
    '<head>',
    '<head>' +
      endpoints
        .map((endpoint) => '\n    <link rel="preconnect" href="' + endpoint + '" crossorigin />')
        .join(''),
  )
  .replace('<title>', '<meta name="referrer" content="no-referrer" />\n    <title>')
  .replace('</body>', () => data('opening', opening) + periods + '</body>')
const initial = await prerender(html, asset('.js'), moduleURL, asset('.woff2'))
await Promise.all([
  writeFile(dir + '/index.html', initial),
  writeFile(dir + '/report.html', reportHTML(select(report, view), report, view, 0, mark)),
  copyFile('docs/scanner.png', dir + '/scanner.png'),
  copyFile('web/mark.svg', dir + '/mark.svg'),
  copyFile('dist/fee-flow.html', dir + '/snapshot.html'),
])
const assets = [asset('.js'), moduleURL, asset('.woff2'), './mark.svg']
await writeFile(dir + '/sw.js', await cacheScript(dir, initial, assets))
