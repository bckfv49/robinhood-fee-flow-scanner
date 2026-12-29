import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { gunzipSync } from 'node:zlib'
import { rank } from '../src/ranking.ts'
import { lockedUpdate } from '../web/lock.ts'
import { feeMap } from '../web/map.ts'

test('a failed scan runs once, with or without Web Locks', async (t) => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'locks')
  t.after(() => {
    if (original) Object.defineProperty(navigator, 'locks', original)
    else Reflect.deleteProperty(navigator, 'locks')
  })
  let acquired = 0
  const locks = {
    request(_scope: string, _options: LockOptions, run: () => Promise<number>) {
      acquired++
      return run()
    },
  }
  for (const value of [locks, undefined, { request: () => Promise.reject(Error('Blocked')) }]) {
    Object.defineProperty(navigator, 'locks', { configurable: true, value })
    let attempts = 0
    const failure = Error('Scanner unavailable')
    await assert.rejects(
      lockedUpdate('feed', async () => {
        attempts++
        throw failure
      }),
      failure,
    )
    assert.equal(attempts, 1)
  }
  assert.equal(acquired, 1)
})

test('fee tiles stay disjoint for extreme weights and skip hidden canvases', () => {
  const sample = rank(JSON.parse(gunzipSync(readFileSync('data/mainnet.json.gz')).toString()), 300)
  const max = Number.MAX_VALUE
  const rows = [max, max, max / 2, 1, Number.MIN_VALUE].map((lp, i) => ({ ...sample[i]!, lp }))
  function render(clientWidth: number, clientHeight: number) {
    const canvas = { clientWidth, clientHeight, innerHTML: '' }
    const container = {
      clientWidth,
      querySelector: (selector: string) => (selector === '.map-tiles' ? canvas : {}),
    }
    feeMap(container as unknown as HTMLElement, rows)
    return canvas.innerHTML
  }
  assert.equal(render(0, 320), '')
  assert.equal(render(640, 0), '')
  for (const [width, height] of [
    [640, 320],
    [320, 640],
  ] as const) {
    const bounds = /left:([^;]+)px;top:([^;]+)px;width:([^;]+)px;height:([^"]+)px"/g
    const tiles = [...render(width, height).matchAll(bounds)].map(([, x, y, w, h]) => ({
      x: Number(x),
      y: Number(y),
      w: Number(w),
      h: Number(h),
    }))
    assert.equal(tiles.length, rows.length)
    for (const [i, { x, y, w, h }] of tiles.entries()) {
      assert.ok([x, y, w, h].every((n) => Number.isFinite(n) && n >= 0))
      assert.ok(x + w <= width && y + h <= height)
      assert.ok(Math.abs((w * h) / (width * height) - rows[i]!.lp / max / 2.5) < 1e-12)
      for (const b of tiles.slice(0, i))
        assert.ok(x + w <= b.x || b.x + b.w <= x || y + h <= b.y || b.y + b.h <= y)
    }
  }
})
