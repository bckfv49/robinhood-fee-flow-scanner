import type { Call, Reply, Request, Result } from './scanner.ts'

declare const SCANNER_MODULE: string
const url = new URL(SCANNER_MODULE, import.meta.url)
export const scope = 'fee-flow:4663:v1:' + location.pathname

// Keep the tab usable when workers are disabled by a browser or an embedding host.
let worker: Worker | undefined
let local: Promise<typeof import('./scanner.ts')> | undefined
let counter = 0
const waiting = new Map<number, { call: Call; finish: (reply: Reply) => void }>()

function receive(reply: Reply) {
  const request = waiting.get(reply.id)
  if (!request) return
  waiting.delete(reply.id)
  request.finish(reply)
}

async function fallback(call: Call) {
  try {
    local ??= import(url.href)
    const scanner = await local
    receive(await scanner.execute(call))
  } catch {
    local = undefined
    receive({ id: call.id, error: 'Scanner unavailable' })
  }
}

function useLocal() {
  worker?.terminate()
  worker = undefined
  for (const { call } of waiting.values()) void fallback(call)
}

try {
  worker = new Worker(url, { type: 'module', name: 'Fee Flow' })
  worker.onmessage = ({ data }: MessageEvent<Reply>) => receive(data)
  worker.onerror = (event) => {
    event.preventDefault()
    useLocal()
  }
  worker.onmessageerror = useLocal
} catch {
  useLocal()
}

export function scan<T extends Request>(request: T): Promise<Result[T['kind']]> {
  const call = { id: ++counter, request, scope }
  return new Promise((resolve, reject) => {
    waiting.set(call.id, {
      call,
      finish(reply) {
        if ('error' in reply) reject(Error(reply.error))
        else resolve(reply.value as Result[T['kind']])
      },
    })
    if (worker) worker.postMessage(call)
    else void fallback(call)
  })
}
