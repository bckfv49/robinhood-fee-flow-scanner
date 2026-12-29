import { siteLinks } from '../src/links.ts'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const output = await build({
  entryPoints: ['web/app.ts'],
  bundle: true,
  write: false,
  minify: true,
  target: 'es2022',
  plugins: [
    {
      name: 'snapshot',
      setup(ctx) {
        ctx.onResolve({ filter: /^\.\/source\.ts$/ }, () => ({ path: resolve('web/offline.ts') }))
      },
    },
  ],
})
const base64 = async (file: string) => (await readFile(file)).toString('base64')
const font = await base64('node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2')
const logo = 'data:image/svg+xml;base64,' + (await base64('web/mark.svg'))
const css = (await readFile('web/app.css', 'utf8')).replace(
  '/geist.woff2',
  'data:font/woff2;base64,' + font,
)
const data = await base64('data/mainnet.json.gz')
const js = output.outputFiles[0]!.text.replaceAll(/<\/script/gi, '<\\/script')
const licenses = await Promise.all(
  ['lucide', '@fontsource-variable/geist'].map((lib) =>
    readFile('node_modules/' + lib + '/LICENSE', 'utf8'),
  ),
)
const html = siteLinks(await readFile('web/index.html', 'utf8'))
  .replaceAll('/mark.svg', logo)
  .replace('class="brand" href="/"', 'class="brand" href="#"')
  .replace(/<link rel="preload"[^>]+>/, '')
  .replace(/<link rel="stylesheet"[^>]+>/, () => '<style>' + css + '</style>')
  .replace(/<script type="module"[^>]+><\/script>/, '')
  .replace(
    '</body>',
    () => `<!--\n${licenses.join('\n').replaceAll('--', '- -')}\n-->
    <script type="application/octet-stream" id="recording">${data}</script>
    <script>${js}</script></body>`,
  )
await mkdir('dist', { recursive: true })
await writeFile('dist/fee-flow.html', html)
