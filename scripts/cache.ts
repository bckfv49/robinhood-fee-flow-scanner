import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { build } from 'esbuild'

export async function cacheScript(dir: string, html: string, assets: string[]) {
  // Include the dated HTML in the release identity even when just the
  // opening snapshot changed. Never enumerate leftover files in dist.
  const files: Record<string, string> = {}
  for (const path of ['./', ...assets]) {
    const bytes = path === './' ? html : await readFile(join(dir, path))
    files[path] = 'sha256-' + createHash('sha256').update(bytes).digest('base64')
  }
  const version = createHash('sha256')
    .update(await readFile('web/sw.ts'))
    .update(JSON.stringify(files))
    .digest('hex')
  const result = await build({
    entryPoints: ['web/sw.ts'],
    bundle: true,
    minify: true,
    target: 'es2022',
    write: false,
    define: { FILES: JSON.stringify(files), VERSION: JSON.stringify(version) },
  })
  return result.outputFiles[0]!.text
}
