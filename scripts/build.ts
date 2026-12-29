import { siteLinks } from '../src/links.ts'
import { build } from 'esbuild'
import { mkdir, copyFile, readFile, writeFile } from 'node:fs/promises'
await mkdir('dist', { recursive: true })
await Promise.all([
  build({
    entryPoints: ['web/app.ts', 'web/app.css'],
    outdir: 'dist',
    bundle: true,
    minify: true,
    target: 'es2022',
    external: ['/geist.woff2'],
    legalComments: 'inline',
  }),
  writeFile(
    'dist/index.html',
    siteLinks(await readFile('web/index.html', 'utf8')).replace(
      'src="/mark.svg"',
      'src="data:image/svg+xml;base64,' + (await readFile('web/mark.svg')).toString('base64') + '"',
    ),
  ),
  copyFile('web/mark.svg', 'dist/mark.svg'),
  copyFile(
    'node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2',
    'dist/geist.woff2',
  ),
])
