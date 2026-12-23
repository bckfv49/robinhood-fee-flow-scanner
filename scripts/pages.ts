import { build } from 'esbuild'
import { readFile, writeFile, copyFile, mkdir } from 'node:fs/promises'
import { resolve, basename } from 'node:path'

const dir = 'dist/pages'
const font = 'node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2'
await mkdir(dir, { recursive: true })
const result = await build({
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
const html = (await readFile('web/index.html', 'utf8'))
  .replace('class="brand" href="/"', 'class="brand" href="./"')
  .replaceAll('/mark.svg', './mark.svg')
  .replace('/app.js', asset('.js'))
  .replace('/app.css', asset('.css'))
  .replace('/geist.woff2', asset('.woff2'))
  .replace('<title>', '<meta name="referrer" content="no-referrer" />\n    <title>')
await Promise.all([
  writeFile(dir + '/index.html', html),
  copyFile('web/mark.svg', dir + '/mark.svg'),
  copyFile('dist/fee-flow.html', dir + '/snapshot.html'),
])
