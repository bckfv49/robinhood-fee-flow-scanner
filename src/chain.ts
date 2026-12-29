import {
  createClient,
  decodeEventLog,
  encodeAbiParameters,
  http,
  keccak256,
  parseAbi,
  parseAbiItem,
  parseAbiParameters,
  toEventSelector,
  toHex,
  type Address,
  type Hex,
  type PublicActions,
  type RpcLog,
} from 'viem'
import { getBlock, getBlockNumber, getChainId, getTransactionReceipt, readContract } from 'viem/actions'
import { robinhood } from 'viem/chains'
import {
  factory,
  manager,
  native,
  reference,
  short,
  type Asset,
  type Page,
  type Pool,
  type Swap,
} from './model.ts'
import { estimate } from './math.ts'

const position = '0x58daec3116aae6d93017baaea7749052e8a04fa7'
const view = '0xf3334192d15450cdd385c8b70e03f9a6bd9e673b'
const v3 = parseAbiItem(
  'event Swap(address indexed sender,address indexed recipient,int256 amount0,int256 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick)',
)
const v4 = parseAbiItem(
  'event Swap(bytes32 indexed id,address indexed sender,int128 amount0,int128 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick,uint24 fee)',
)
const init = parseAbiItem(
  'event Initialize(bytes32 indexed id,address indexed currency0,address indexed currency1,uint24 fee,int24 tickSpacing,address hooks,uint160 sqrtPriceX96,int24 tick)',
)
const created = parseAbiItem(
  'event PoolCreated(address indexed token0,address indexed token1,uint24 indexed fee,int24 tickSpacing,address pool)',
)
const signatures = [v3, v4, init, created].map((e) => toEventSelector(e))
const abi = parseAbi([
  'function poolKeys(bytes25) view returns (address,address,uint24,int24,address)',
  'function getSlot0(bytes32) view returns (uint160,int24,uint24,uint24)',
  'function token0() view returns (address)',
  'function token1() view returns (address)',
  'function fee() view returns (uint24)',
  'function getPool(address,address,uint24) view returns (address)',
  'function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)',
  'function symbol() view returns (string)',
])
const lower = (s: Hex) => s.toLowerCase() as Hex
type Key = readonly [Address, Address, number, number, Address]
// Import only these read actions so the browser bundle can omit unused client features.
type ReaderActions = Pick<
  PublicActions<ReturnType<typeof http>, typeof robinhood>,
  'getBlock' | 'getBlockNumber' | 'getChainId' | 'getTransactionReceipt' | 'readContract'
>
export const poolId = (key: Key) =>
  keccak256(encodeAbiParameters(parseAbiParameters('address,address,uint24,int24,address'), key))

async function groups<A, B>(items: A[], size: number, read: (item: A) => Promise<B>) {
  const values: B[] = []
  for (let i = 0; i < items.length; i += size)
    values.push(...(await Promise.all(items.slice(i, i + size).map(read))))
  return values
}

function decode<T extends typeof v3 | typeof v4 | typeof init | typeof created>(event: T, log: RpcLog) {
  return decodeEventLog({
    abi: [event],
    data: log.data,
    topics: log.topics as [Hex, ...Hex[]],
    strict: true,
  })
}

function isPinax(url?: string) {
  try {
    return !!url && new URL(url).origin === 'https://robinhood.rpc.pinax.network'
  } catch {
    return false
  }
}

function rpcJson(text: string, message: string): unknown {
  try {
    return JSON.parse(text)
  } catch (cause) {
    throw Error(message, { cause })
  }
}

// Pinax can return a bare object for a one-item batch. Send a single
// request in that case and restore the array expected by the batch reader.
export const fetchBatch: typeof fetch = async (input, init) => {
  if (typeof init?.body !== 'string') return fetch(input, init)
  const calls = rpcJson(init.body, 'Invalid RPC request')
  if (!Array.isArray(calls) || calls.length !== 1) return fetch(input, init)
  const call: unknown = calls[0]
  if (typeof call !== 'object' || call === null || !('id' in call)) throw Error('Invalid RPC request')
  const response = await fetch(input, { ...init, body: JSON.stringify(call) })
  if (!response.ok) return response
  const reply = rpcJson(await response.text(), 'Unexpected RPC response')
  if (
    typeof reply !== 'object' ||
    reply === null ||
    !('id' in reply) ||
    String(reply.id) !== String(call.id) ||
    !('result' in reply || 'error' in reply)
  )
    throw Error('Unexpected RPC response')
  return Response.json([reply])
}

export class Reader {
  client
  known = new Map<Hex, Pool>()
  forks = new Set<Hex>()
  symbols = new Map<Hex, string>([[native, 'ETH']])
  private readonly compact: boolean
  constructor(url?: string, compact = false, timeout = compact ? 8500 : 20000) {
    this.compact = compact
    this.client = createClient({
      chain: robinhood,
      cacheTime: 0,
      batch: { multicall: { batchSize: 4096, wait: compact ? 0 : 4 } },
      transport: http(url, {
        timeout,
        fetchFn: isPinax(url) ? fetchBatch : undefined,
        // BrowserFeed retries on a different node. Retrying here as well can
        // keep a cold tab waiting on the same stalled connection twice.
        retryCount: compact ? 0 : 4,
        retryDelay: 1200,
        batch: { batchSize: 40, wait: compact ? 28 : 8 },
        ...(compact
          ? ({ fetchOptions: { credentials: 'omit', referrerPolicy: 'no-referrer' } } as const)
          : {}),
      }),
    }).extend((client): ReaderActions => ({
      getBlock: (args) => getBlock(client, args),
      getBlockNumber: (args) => getBlockNumber(client, args),
      getChainId: () => getChainId(client),
      getTransactionReceipt: (args) => getTransactionReceipt(client, args),
      readContract: (args) => readContract(client, args),
    }))
  }

  remember(pages: Page[]) {
    for (const page of pages)
      for (const pool of page.pools) {
        this.known.set(pool.id, pool)
        for (const token of pool.assets) this.symbols.set(token.address, token.symbol)
      }
    this.trimCaches()
  }

  async connect() {
    if ((await this.client.getChainId()) !== robinhood.id) throw Error('Expected chain 4663')
  }

  async height() {
    return Number(await this.client.getBlockNumber())
  }

  async header(n: number) {
    const b = await this.client.getBlock({ blockNumber: BigInt(n) })
    return { hash: b.hash, time: Number(b.timestamp), parent: b.parentHash }
  }

  async resolve(
    ids: Hex[],
    keys: Map<Hex, Key>,
    births: Map<Hex, number>,
    blockNumber: bigint,
    readCut?: (id: Hex, version: Pool['version']) => Promise<void>,
  ) {
    const chain = this.client
    // Pools can share a token before any symbol lookup in this batch has completed.
    const pending = new Map<Hex, Promise<Asset>>()
    const asset = (token: Address) => {
      const address = lower(token)
      const cached = this.symbols.get(address)
      if (cached) return { address, symbol: cached }
      let request = pending.get(address)
      if (!request) {
        request = chain
          .readContract({ address, abi, functionName: 'symbol', blockNumber })
          .catch(contractFailure)
          .then((result) => {
            const raw = result?.trim() ?? ''
            const symbol = /^[a-zA-Z0-9._$+-]{1,16}$/.test(raw) ? raw : short(address)
            this.symbols.set(address, symbol)
            return { address, symbol }
          })
        pending.set(address, request)
      }
      return request
    }
    const load = async (id: Hex): Promise<Pool | undefined> => {
      const cached = this.known.get(id)
      if (cached && !births.has(id)) {
        await readCut?.(id, cached.version)
        return cached
      }
      if (this.forks.has(id)) return
      let addresses: readonly [Address, Address], fee: number, hook: Address | undefined
      const version = id.length === 42 ? 3 : 4
      if (version === 4) {
        const key =
          keys.get(id) ??
          (await chain.readContract({
            address: position,
            abi,
            blockNumber,
            functionName: 'poolKeys',
            args: [id.slice(0, 52) as Hex],
          }))
        if (poolId(key) !== id) return
        addresses = [key[0], key[1]]
        fee = key[2]
        hook = lower(key[4])
      } else {
        const base = { address: id, abi, blockNumber }
        // A revert on one method must not hide a transport error on another.
        const [a, b, tier] = await Promise.all([
          chain.readContract({ ...base, functionName: 'token0' }).catch(contractFailure),
          chain.readContract({ ...base, functionName: 'token1' }).catch(contractFailure),
          chain.readContract({ ...base, functionName: 'fee' }).catch(contractFailure),
        ])
        if (!a || !b || tier === undefined) {
          this.forks.add(id)
          return
        }
        const official = await chain.readContract({
          address: factory,
          abi,
          blockNumber,
          functionName: 'getPool',
          args: [a, b, tier],
        })
        if (lower(official) !== id) {
          this.forks.add(id)
          return
        }
        addresses = [a, b]
        fee = tier
      }
      // Only verified pools reach this point. Batch their cuts with symbol reads.
      const [a, b] = await Promise.all([
        asset(addresses[0]),
        asset(addresses[1]),
        readCut?.(id, version),
      ])
      const pool: Pool = {
        id,
        version,
        fee,
        hook,
        created: births.get(id),
        assets: [a, b],
      }
      this.known.set(id, pool)
      return pool
    }
    // Schedule a typical browser range together. The client's byte-limited
    // multicalls still split large payloads, without serializing every 160 pools.
    const pools = await groups(ids, this.compact ? 640 : 32, load)
    return pools.filter((p): p is Pool => !!p)
  }

  // Contract metadata is recoverable. Keep enough entries for active pools,
  // without retaining every unrelated emitter for the lifetime of the process.
  private trimCaches() {
    for (const entries of [this.forks, this.symbols, this.known]) {
      if (entries.size <= 25000) continue
      for (const id of entries.keys()) {
        if (id !== native) entries.delete(id)
        if (entries.size <= 20000) break
      }
    }
  }

  async scan(from: number, to: number, previous?: Hex, prior?: () => Page[]): Promise<Page> {
    this.trimCaches()
    const blockNumber = BigInt(to)
    const readLogs = () =>
      this.client.request({
        method: 'eth_getLogs',
        params: [
          {
            fromBlock: toHex(from),
            toBlock: toHex(to),
            topics: [signatures],
          },
        ],
      })
    // Batch the initial log request with its headers in the browser.
    // On subsequent scans, verify the parent before spending work on more logs.
    const [first, end, initial] = await Promise.all([
      this.header(from),
      this.header(to),
      this.compact && !previous ? readLogs() : undefined,
    ])
    if (previous && first.parent !== previous) throw new Reorg()
    // The archive may have arrived while fetching logs. Reuse token and
    // pool metadata only after the first live header confirms its boundary.
    const history = prior?.()
    const anchor = history?.at(-1)
    if (
      history &&
      anchor &&
      anchor.to + 1 === from &&
      anchor.hash === first.parent &&
      anchor.end <= first.time
    )
      this.remember(history)
    const logs = initial ?? (await readLogs())
    if (logs.length >= 10000) throw Error('Reduce page size')
    const keys = new Map<Hex, Key>(),
      births = new Map<Hex, number>()
    const candidates = new Map<Hex, RpcLog[]>()
    let excluded = 0,
      unpriced = 0
    const hashes = new Map<number, Hex>([
      [from, first.hash],
      [to, end.hash],
    ])
    for (const log of logs) {
      const n = Number(log.blockNumber)
      if (
        log.removed ||
        !log.blockHash ||
        !log.blockNumber ||
        !log.transactionHash ||
        !log.logIndex ||
        !Number.isSafeInteger(n) ||
        n < from ||
        n > to
      )
        throw Error('Incomplete or out-of-range log')
      if (hashes.has(n) && hashes.get(n) !== log.blockHash) throw new Reorg()
      hashes.set(n, log.blockHash)
      if (log.topics[0]) log.topics[0] = lower(log.topics[0])
      if (log.topics[1]) log.topics[1] = lower(log.topics[1])
      log.transactionHash = lower(log.transactionHash)
      const address = lower(log.address),
        sig = log.topics[0]
      if (sig === signatures[2] && address === manager) {
        const { args: a } = decode(init, log)
        keys.set(a.id, [a.currency0, a.currency1, a.fee, a.tickSpacing, a.hooks])
        births.set(a.id, Number(log.blockNumber))
      } else if (sig === signatures[3] && address === factory) {
        births.set(lower(decode(created, log).args.pool), Number(log.blockNumber))
      } else if (sig === signatures[0] || (sig === signatures[1] && address === manager)) {
        const id = sig === signatures[0] ? address : log.topics[1]
        if (!id) continue
        if (!candidates.has(id)) candidates.set(id, [])
        candidates.get(id)!.push(log)
      }
    }
    const ids = [...new Set([...candidates.keys(), ...births.keys()])]
    const slot = (id: Hex) =>
      this.client.readContract({ address: view, abi, blockNumber, functionName: 'getSlot0', args: [id] })
    const quote = slot(reference)
    const cuts = new Map<Hex, number>()
    const readCut = async (id: Hex, version: Pool['version']) => {
      if (!candidates.has(id)) return
      const packed =
        version === 4
          ? (await (id === reference ? quote : slot(id)))[2]
          : (await this.client.readContract({ address: id, abi, blockNumber, functionName: 'slot0' }))[5]
      cuts.set(id, packed)
    }
    const [[price], pools] = await Promise.all([
      quote,
      this.resolve(ids, keys, births, blockNumber, readCut),
    ])
    const poolMap = new Map(pools.map((p) => [p.id, p]))
    const valid: RpcLog[] = []
    for (const [id, list] of candidates) {
      if (poolMap.has(id)) valid.push(...list)
      else excluded += list.length
    }

    const eth = price > 0n ? (Number(price) / 2 ** 96) ** 2 * 1e12 : null

    const blocks = new Map<number, Hex>()
    const times = new Map<number, number>()
    if (this.compact) {
      times.set(from, first.time)
      times.set(to, end.time)
    }
    for (const log of valid) {
      const n = Number(log.blockNumber)
      blocks.set(n, log.blockHash!)
      // The public endpoint includes blockTimestamp. Older RPCs need a header lookup.
      const raw = (log as RpcLog & { blockTimestamp?: Hex }).blockTimestamp
      if (!this.compact || !raw) continue
      const t = Number(raw)
      if (
        !Number.isSafeInteger(t) ||
        t < first.time ||
        t > end.time ||
        (times.has(n) && times.get(n) !== t)
      )
        throw new Reorg()
      times.set(n, t)
    }
    await groups(
      [...blocks.keys()].filter((n) => !times.has(n)),
      32,
      async (n) => {
        const b = await this.header(n)
        if (b.hash !== blocks.get(n)) throw new Reorg()
        times.set(n, b.time)
      },
    )
    const swaps: Swap[] = []
    const seen = new Map<string, Hex>()
    for (const log of valid) {
      const pool = log.topics[0] === signatures[0] ? lower(log.address) : log.topics[1]!
      const p = poolMap.get(pool)!
      const block = Number(log.blockNumber),
        index = Number(log.logIndex)
      const unique = block + '-' + index
      if (seen.has(unique)) {
        if (seen.get(unique) !== log.transactionHash) throw new Reorg()
        continue
      }
      seen.set(unique, log.transactionHash!)
      const trade = p.version === 3 ? decode(v3, log).args : decode(v4, log).args
      const metrics = estimate(p, trade, cuts.get(pool)!, eth)
      if (!metrics) {
        excluded++
        continue
      }
      if (metrics.lp === null) unpriced++
      swaps.push({
        pool,
        time: times.get(block)!,
        block,
        hash: log.transactionHash!,
        log: index,
        ...metrics,
      })
    }
    swaps.sort((a, b) => a.block - b.block || a.log - b.log)
    if (this.compact && swaps.some((s, i) => i > 0 && s.time < swaps[i - 1]!.time)) throw new Reorg()
    if ((await this.header(to)).hash !== end.hash) throw new Reorg()
    return {
      from,
      to,
      ...(this.compact && { parent: first.parent }),
      hash: end.hash,
      start: first.time,
      end: end.time,
      pools,
      swaps,
      excluded,
      unpriced,
      eth,
    }
  }
}

// A nonstandard token or unrelated v3 lookalike is optional. Transport failures are not.
function contractFailure(error: unknown): undefined {
  let cause = error
  let contract = false
  while (cause instanceof Error) {
    // viem also wraps generic JSON-RPC internal errors (-32603) as reverts.
    // Never cache an upstream outage as a permanent contract property.
    if (
      cause.name === 'InternalRpcError' &&
      !('details' in cause && /execution reverted/i.test(String(cause.details)))
    )
      throw error
    if (
      /^(ContractFunction(Reverted|ZeroData)Error|AbiDecoding.*Error|RawContractError)$/.test(cause.name)
    )
      contract = true
    cause = cause.cause
  }
  if (!contract) throw error
}

// Providers reject an oversized range explicitly or truncate at the log cap.
export function oversized(error: unknown) {
  if (!(error instanceof Error)) return false
  const reason = 'details' in error ? String(error.details) : error.message
  return /Reduce page size|too many results|response size|block range|Status: 413/i.test(
    reason.slice(0, 200),
  )
}

export class Reorg extends Error {}
