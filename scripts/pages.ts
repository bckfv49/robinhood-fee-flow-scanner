import { gunzipSync } from 'node:zlib'
import { replay } from '../src/ranking.ts'
import { select, defaultView } from '../web/selection.ts'
import { reportHTML } from '../web/report.ts'
import { endpoints } from '../web/providers.ts'
import { build } from 'esbuild'
import { readFile, writeFile, copyFile, mkdir } from 'node:fs/promises'
import { resolve, basename } from 'node:path'

const dir = 'dist/pages'
const font = 'node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2'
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
const report = replay(JSON.parse(gunzipSync(await readFile('data/mainnet.json.gz')).toString()), 300)
const view = defaultView()
const html = (await readFile('web/index.html', 'utf8'))
  .replace('class="brand" href="/"', 'class="brand" href="./"')
  .replace('src="/mark.svg"', 'src="' + mark + '"')
  .replace('href="/mark.svg"', 'href="./mark.svg"')
  .replace('/app.js', asset('.js'))
  .replace('/app.css', asset('.css'))
  .replace('/geist.woff2', asset('.woff2'))
  .replace('<head>', '<head>\n    <link rel="preconnect" href="' + endpoints[0] + '" crossorigin />')
  .replace('<title>', '<meta name="referrer" content="no-referrer" />\n    <title>')
await Promise.all([
  writeFile(dir + '/index.html', html),
  writeFile(dir + '/report.html', reportHTML(select(report, view), report, view, 0, mark)),
  copyFile('docs/scanner.png', dir + '/scanner.png'),
  copyFile('web/mark.svg', dir + '/mark.svg'),
  copyFile('dist/fee-flow.html', dir + '/snapshot.html'),
])
