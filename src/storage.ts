import { setTimeout as wait } from 'node:timers/promises'
import postgres from 'postgres'
import { createClient } from 'redis'
import { historySeconds, type Page, type Swap, type Hex } from './model.ts'

const scope = 'fee-flow:4663:'
export function retentionDays(raw?: string) {
  const value = raw?.trim()
  if (!value) return
  const days = Number(value)
  // make_interval takes a signed 32-bit integer for its days argument.
  if (!/^\d+$/.test(value) || days < 1 || days > 2147483647)
    throw Error('RETENTION_DAYS must be a positive integer')
  return days
}

export async function storage(db?: string, redisUrl?: string, days?: number) {
  let nextCleanup = 0
  const sql = db ? postgres(db, { max: 2, connect_timeout: 6, onnotice: () => {} }) : null
  const cache = redisUrl
    ? createClient({
        url: redisUrl,
        disableOfflineQueue: true,
        socket: {
          connectTimeout: 4000,
          reconnectStrategy: (n) => Math.min(250 * (n + 1), 10000),
        },
      })
    : null
  if (sql) {
    await sql`CREATE EXTENSION IF NOT EXISTS timescaledb`
    await sql`CREATE TABLE IF NOT EXISTS flow_pages (
      first_block bigint PRIMARY KEY, last_block bigint NOT NULL, meta jsonb NOT NULL)`
    await sql`CREATE TABLE IF NOT EXISTS flow_swaps (
      at_time timestamptz NOT NULL, block_no bigint NOT NULL, log_no integer NOT NULL,
      pool text NOT NULL, event jsonb NOT NULL, PRIMARY KEY(at_time,block_no,log_no))`
    await sql`SELECT create_hypertable('flow_swaps','at_time',if_not_exists=>true)`
    await sql`CREATE INDEX IF NOT EXISTS flow_pool_time ON flow_swaps(pool,at_time DESC)`
    await sql`CREATE INDEX IF NOT EXISTS flow_by_block ON flow_swaps(block_no)`
    await sql`CREATE INDEX IF NOT EXISTS flow_last_block ON flow_pages(last_block)`
    await sql`CREATE INDEX IF NOT EXISTS flow_end_time ON flow_pages(((meta->>'end')::bigint))`
    if (days !== undefined) {
      await sql.begin(async (t) => {
        // Preserve the existing job and its schedule across routine restarts.
        const [policy] = await t`SELECT (config->>'drop_after')::interval =
          make_interval(days => ${days}::int) AS matches FROM timescaledb_information.jobs
          WHERE hypertable_schema = current_schema() AND hypertable_name = 'flow_swaps'
          AND proc_name = 'policy_retention'`
        if (policy?.matches) return
        if (policy) await t`SELECT remove_retention_policy('flow_swaps')`
        await t`SELECT add_retention_policy('flow_swaps', drop_after => make_interval(days => ${days}::int))`
      })
    }
  }
  if (cache) {
    cache.on('error', () => console.error('Redis unavailable'))
    // Redis is a delivery guard. Its outage must not stop block ingestion.
    await Promise.race([
      cache.connect().catch(() => console.error('Redis connection failed')),
      wait(4000, undefined, { ref: false }),
    ])
  }
  return {
    async restore(): Promise<Page[]> {
      if (!sql) return []
      const recent = await sql`SELECT meta FROM flow_pages WHERE (meta->>'end')::bigint >=
        extract(epoch FROM now())-${historySeconds} ORDER BY first_block`
      const pages = recent.map((r) => ({ ...r.meta, swaps: [] }) as Page)
      if (!pages.length) return []
      // Never bridge a gap left by a long outage.
      for (let j = pages.length - 1; j > 0; j--) {
        if (pages[j]!.from !== pages[j - 1]!.to + 1) {
          pages.splice(0, j)
          break
        }
      }
      const events =
        await sql`SELECT event FROM flow_swaps WHERE at_time>=to_timestamp(${pages[0]!.start})
        AND block_no>=${pages[0]!.from} ORDER BY block_no,log_no`
      let i = 0
      for (const row of events) {
        const s = row.event as Swap
        while (pages[i] && pages[i]!.to < s.block) i++
        if (pages[i] && s.block >= pages[i]!.from) pages[i]!.swaps.push(s)
      }
      return pages
    },
    async save(page: Page) {
      if (!sql) return
      const { swaps, ...meta } = page
      const cleanup = days !== undefined && Date.now() >= nextCleanup
      await sql.begin(async (t) => {
        // If a fork splits a saved batch, remove the entire invalid batch, including its prefix.
        const removed =
          await t`DELETE FROM flow_pages WHERE last_block>=${page.from} RETURNING first_block`
        const boundary = removed.reduce((n, r) => Math.min(n, Number(r.first_block)), page.from)
        await t`DELETE FROM flow_swaps WHERE block_no>=${boundary}`
        await t`INSERT INTO flow_pages VALUES (${page.from},${page.to},${JSON.stringify(meta)}::text::jsonb)`
        if (swaps.length)
          await t`INSERT INTO flow_swaps
          SELECT to_timestamp((s->>'time')::bigint),(s->>'block')::bigint,(s->>'log')::int,s->>'pool',s
          FROM jsonb_array_elements(${JSON.stringify(swaps)}::text::jsonb) AS s`
        if (cleanup)
          await t`DELETE FROM flow_pages WHERE (meta->>'end')::bigint <
            floor(extract(epoch FROM now() - make_interval(days => ${days}::int)))::bigint`
      })
      if (cleanup) nextCleanup = Date.now() + 3600000
    },
    async claim(id: Hex) {
      return !cache || !!(await cache.set(scope + 'sent:' + id, '1', { NX: true, EX: 1800 }))
    },
    async release(id: Hex) {
      if (cache) await cache.del(scope + 'sent:' + id)
    },
    async close() {
      if (cache?.isOpen) cache.destroy()
      await sql?.end({ timeout: 5 })
    },
  }
}
