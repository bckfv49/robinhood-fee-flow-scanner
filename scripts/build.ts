import { build } from 'esbuild'
import { mkdir, copyFile } from 'node:fs/promises'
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
  copyFile('web/index.html', 'dist/index.html'),
  copyFile('web/mark.svg', 'dist/mark.svg'),
  copyFile(
    'node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2',
    'dist/geist.woff2',
  ),
])
