/// <reference lib="webworker" />

// One complete, immutable scanner per deployment. Every GitHub Pages project
// under this account shares an origin, so the cache belongs to this path only.
declare const FILES: Record<string, string>
declare const VERSION: string
const worker = self as unknown as ServiceWorkerGlobalScope
const root = worker.registration.scope
const prefix = 'fee-flow:' + root + ':'
const current = prefix + VERSION
const resources = new Map(
  Object.entries(FILES).map(([file, integrity]) => [new URL(file, root).href, integrity]),
)

async function install() {
  const cache = await caches.open(current)
  // A stale CDN edge, partial rollout or interrupted download must not replace
  // a working installation. addAll commits only after every response succeeds.
  const requests = Array.from(
    resources,
    ([url, integrity]) =>
      new Request(url, {
        integrity,
        cache: url === root ? 'no-cache' : 'default',
        redirect: 'error',
      }),
  )
  await cache.addAll(requests)
}

worker.addEventListener('install', (event) => {
  event.waitUntil(install())
})

async function activate() {
  // Leave the previous worker in charge while its tabs are open.
  const names = await caches.keys()
  await Promise.all(
    names.filter((key) => key.startsWith(prefix) && key !== current).map((key) => caches.delete(key)),
  )
  await worker.clients.claim()
}
worker.addEventListener('activate', (event) => {
  event.waitUntil(activate())
})

async function serve(request: Request, key: string) {
  const cached = await caches.match(key, { cacheName: current }).catch(() => undefined)
  return cached ?? fetch(request)
}

worker.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET' || !request.url.startsWith(root) || request.headers.has('range')) return
  const url = new URL(request.url)
  if (request.mode === 'navigate') {
    url.search = ''
    url.hash = ''
    if (url.href === root || url.href === root + 'index.html') event.respondWith(serve(request, root))
  } else if (url.href !== root && resources.has(url.href)) {
    event.respondWith(serve(request, url.href))
  }
})

export {}
